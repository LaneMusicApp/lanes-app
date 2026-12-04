import { safeImage } from "./presentation.mjs";

export async function sidebarPins(request, db, { owner, readBody, json, error }) {
  if (!["GET", "PUT"].includes(request.method)) return json({ code: "METHOD_NOT_ALLOWED" }, 405);
  if (request.method === "PUT") {
    const body = await readBody(request, 256 * 1024);
    if (!Array.isArray(body.pins) || body.pins.length > 30) error(400, "INVALID_PINS", "Invalid sidebar pins.");
    const pins = [];
    const seen = new Set();
    for (const pin of body.pins) {
      if (!pin || !["artist", "album", "playlist"].includes(pin.kind) ||
        typeof pin.id !== "string" || !pin.id || pin.id.length > 250 ||
        typeof pin.title !== "string" || typeof pin.href !== "string" || pin.href.length > 1500 ||
        !/^\/(?:artist|collection|library\/playlist)(?:[?#]|$)/.test(pin.href)) continue;
      const key = `${pin.kind}:${pin.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const imageUrl = safeImage(pin.imageUrl);
      pins.push({ kind: pin.kind, id: pin.id, title: pin.title.slice(0, 300), href: pin.href,
        ...(imageUrl && imageUrl.length <= 2048 ? { imageUrl } : {}) });
    }
    const command = body.onlyIfMissing === true
      ? "INSERT INTO sidebar_pins(owner,pins_json) VALUES(?,?) ON CONFLICT(owner) DO NOTHING"
      : "INSERT INTO sidebar_pins(owner,pins_json) VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET pins_json=excluded.pins_json";
    await db.batch([db.prepare(command).bind(owner, JSON.stringify(pins))]);
    if (body.onlyIfMissing !== true) return json({ pins });
  }
  const row = await db.prepare("SELECT pins_json FROM sidebar_pins WHERE owner=?").bind(owner).first();
  return json({ pins: row ? JSON.parse(row.pins_json) : null });
}
