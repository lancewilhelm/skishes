// Send 40 milliseconds at a time without routing the microphone to the speaker.
class VoiceCapture extends AudioWorkletProcessor {
  buffer = new Float32Array(Math.round(sampleRate * 0.04));
  offset = 0;

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (const sample of channel) {
      this.buffer[this.offset++] = sample;
      if (this.offset === this.buffer.length) {
        this.port.postMessage(this.buffer, [this.buffer.buffer]);
        this.buffer = new Float32Array(Math.round(sampleRate * 0.04));
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor("skishes-voice-capture", VoiceCapture);
