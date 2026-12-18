// Batch about 32 ms at a time; the output stays silent, so the mic never feeds the speakers.
class CallMicrophone extends AudioWorkletProcessor {
  buffer = new Float32Array(Math.round(sampleRate * 0.032));
  offset = 0;

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (const sample of channel) {
      this.buffer[this.offset++] = sample;
      if (this.offset === this.buffer.length) {
        this.port.postMessage(this.buffer, [this.buffer.buffer]);
        this.buffer = new Float32Array(Math.round(sampleRate * 0.032));
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('noctis-call-mic', CallMicrophone);
