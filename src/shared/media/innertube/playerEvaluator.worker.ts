// The provider's player functions run outside the Electron renderer so the UI
// can enforce a CSP without unsafe-eval.
self.onmessage = ({ data }: MessageEvent<{ output: string; args: string[] }>) => {
  try {
    const result = new Function(`${data.output}\nreturn process(${data.args.join(", ")});`)();
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};

export {};
