import { Mp3Encoder } from "@breezystack/lamejs";

type Request = { channels: Float32Array[]; sampleRate: number };
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage: (message: Blob | null) => void;
};

const FRAME_SIZE = 1152;

scope.onmessage = ({ data: { channels, sampleRate } }) => {
  try {
    const encoder = new Mp3Encoder(channels.length, sampleRate, 192);
    const frames = channels.map(() => new Int16Array(FRAME_SIZE));
    const chunks: Uint8Array<ArrayBuffer>[] = [];

    for (let offset = 0; offset < channels[0].length; offset += FRAME_SIZE) {
      const length = Math.min(FRAME_SIZE, channels[0].length - offset);
      for (const [channel, frame] of frames.entries()) {
        const samples = channels[channel];
        for (let index = 0; index < length; index++) {
          const sample = Math.max(-1, Math.min(1, samples[offset + index]));
          frame[index] = sample * (sample < 0 ? 32768 : 32767);
        }
      }

      const bytes = encoder.encodeBuffer(frames[0].subarray(0, length), frames[1]?.subarray(0, length));
      if (bytes.length) chunks.push(Uint8Array.from(bytes));
    }

    chunks.push(Uint8Array.from(encoder.flush()));
    scope.postMessage(new Blob(chunks, { type: "audio/mpeg" }));
  } catch {
    scope.postMessage(null);
  }
};
