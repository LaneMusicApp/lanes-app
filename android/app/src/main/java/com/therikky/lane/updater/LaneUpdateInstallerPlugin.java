package com.therikky.lane.updater;

import android.content.Intent;
import android.content.ClipData;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.*;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.net.ssl.HttpsURLConnection;

/** Downloads only an official Oryva release; Android's installer enforces the signing lineage. */
@CapacitorPlugin(name = "LaneUpdateInstaller")
public class LaneUpdateInstallerPlugin extends Plugin {
    private static final long MAX_BYTES = 500L * 1024 * 1024;
    private final AtomicBoolean downloading = new AtomicBoolean(false);
    private volatile File prepared;
    private volatile String preparedHash;
    private volatile String preparedVersion;

    static boolean officialStart(URL url) {
        return "https".equals(url.getProtocol()) && "github.com".equalsIgnoreCase(url.getHost())
            && url.getPort() == -1 && url.getUserInfo() == null
            && url.getPath().matches("(?i)/(OryvaMusicApp/oryva-app|(LaneMusicApp|therikky-lk)/lanes-app)/releases/download/[^/]+/[^/]+\\.apk");
    }

    private static boolean trustedRedirect(URL url) {
        String host = url.getHost().toLowerCase(Locale.ROOT);
        return "https".equals(url.getProtocol()) && url.getPort() == -1 && url.getUserInfo() == null
            && (officialStart(url) || host.equals("release-assets.githubusercontent.com")
                || host.equals("objects.githubusercontent.com") || host.equals("github-releases.githubusercontent.com"));
    }

    private static String hex(byte[] bytes) {
        StringBuilder s = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) s.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return s.toString();
    }

    private void validateArchive(File file, String expectedVersion) throws Exception {
        PackageManager pm = getContext().getPackageManager();
        PackageInfo apk = pm.getPackageArchiveInfo(file.getAbsolutePath(), 0);
        PackageInfo installed = pm.getPackageInfo(getContext().getPackageName(), 0);
        if (apk == null || !installed.packageName.equals(apk.packageName) || apk.versionName == null || !apk.versionName.equals(expectedVersion) || !apk.versionName.matches("(?:[2-9]|[1-9][0-9]+)\\.(?:0|[1-9][0-9]*)\\.(?:0|[1-9][0-9]*)")) {
            throw new SecurityException("The update does not match the requested release");
        }
        long next = Build.VERSION.SDK_INT >= 28 ? apk.getLongVersionCode() : apk.versionCode;
        long current = Build.VERSION.SDK_INT >= 28 ? installed.getLongVersionCode() : installed.versionCode;
        if (next <= current) throw new SecurityException("The update version is not newer");
    }

    @PluginMethod
    public void prepare(PluginCall call) {
        final String url = call.getString("url", "");
        final String sha = call.getString("sha256", "").toLowerCase(Locale.ROOT);
        final String version = call.getString("version", "");
        if (!version.matches("(?:[2-9]|[1-9][0-9]+)\\.(?:0|[1-9][0-9]*)\\.(?:0|[1-9][0-9]*)")) { call.reject("Invalid update version"); return; }
        if (!sha.matches("[a-f0-9]{64}")) { call.reject("Missing update checksum"); return; }
        if (!downloading.compareAndSet(false, true)) { call.reject("Update download already running"); return; }
        prepared = null; preparedHash = null; preparedVersion = null;
        new Thread(() -> {
            File tmp = new File(getContext().getCacheDir(), "lane-update-part.apk");
            File apk = new File(getContext().getCacheDir(), "lane-update.apk");
            HttpsURLConnection connection = null;
            try {
                URL current = new URL(url);
                if (!officialStart(current)) throw new SecurityException("Untrusted update URL");
                for (int i = 0; i < 6; i++) {
                    if (!trustedRedirect(current)) throw new SecurityException("Untrusted update redirect");
                    connection = (HttpsURLConnection) current.openConnection();
                    connection.setInstanceFollowRedirects(false);
                    connection.setConnectTimeout(20000); connection.setReadTimeout(30000);
                    connection.setRequestProperty("Accept-Encoding", "identity");
                    int code = connection.getResponseCode();
                    if (code == 200) break;
                    if (code < 300 || code >= 400) throw new IOException("Download HTTP " + code);
                    String location = connection.getHeaderField("Location");
                    connection.disconnect(); connection = null;
                    if (location == null) throw new IOException("Missing download redirect");
                    current = new URL(current, location);
                }
                if (connection == null || connection.getResponseCode() != 200) throw new IOException("Too many redirects");
                long total = connection.getContentLengthLong();
                if (total > MAX_BYTES) throw new IOException("APK is too large");
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long bytes = 0, start = System.currentTimeMillis(), last = 0;
                try (InputStream input = connection.getInputStream(); FileOutputStream out = new FileOutputStream(tmp)) {
                    byte[] buffer = new byte[65536]; int n;
                    while ((n = input.read(buffer)) != -1) {
                        bytes += n;
                        if (bytes > MAX_BYTES) throw new IOException("APK is too large");
                        digest.update(buffer, 0, n); out.write(buffer, 0, n);
                        long now = System.currentTimeMillis();
                        if (now - last >= 250) {
                            last = now;
                            JSObject progress = new JSObject();
                            progress.put("transferred", bytes); progress.put("total", Math.max(0, total));
                            progress.put("percent", total > 0 ? Math.min(100, bytes * 100.0 / total) : 0);
                            progress.put("bytesPerSecond", bytes * 1000 / Math.max(1, now - start));
                            notifyListeners("progress", progress);
                        }
                    }
                    out.getFD().sync();
                }
                if (total > 0 && total != bytes) throw new IOException("Incomplete APK");
                if (!sha.equals(hex(digest.digest()))) throw new SecurityException("APK checksum mismatch");
                validateArchive(tmp, version);
                if (apk.exists() && !apk.delete()) throw new IOException("Cannot replace cached APK");
                if (!tmp.renameTo(apk)) throw new IOException("Cannot save APK");
                preparedHash = sha; preparedVersion = version; prepared = apk;
                call.resolve();
            } catch (Exception e) {
                tmp.delete(); apk.delete();
                call.reject(e.getMessage() == null ? "APK preparation failed" : e.getMessage());
            } finally {
                if (connection != null) connection.disconnect();
                downloading.set(false);
            }
        }, "LaneUpdateDownload").start();
    }

    @PluginMethod
    public void install(PluginCall call) {
        final File apk = prepared;
        final String sha = preparedHash;
        final String version = preparedVersion;
        if (downloading.get() || apk == null || sha == null || version == null || !apk.isFile()) { call.reject("No verified APK"); return; }
        getActivity().runOnUiThread(() -> {
            try {
                if (Build.VERSION.SDK_INT >= 26 && !getContext().getPackageManager().canRequestPackageInstalls()) {
                    getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getContext().getPackageName())));
                    JSObject response = new JSObject(); response.put("needsPermission", true); call.resolve(response); return;
                }
                validateArchive(apk, version);
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(uri, "application/vnd.android.package-archive");
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                intent.setClipData(ClipData.newRawUri("Oryva update", uri));
                getActivity().startActivity(intent);
                call.resolve(new JSObject());
            } catch (Exception e) { call.reject("Cannot open Android installer: " + e.getMessage()); }
        });
    }
}
