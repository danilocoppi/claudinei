// O navegador converte para 16 kHz no AudioContext. Enviar cada bloco evita
// deixar o fim de uma palavra preso em um buffer ao soltar o atalho.
class PcmCapture extends AudioWorkletProcessor {
  process(inputs) {
    const samples = inputs[0]?.[0]
    if (samples) this.port.postMessage(samples)
    return true
  }
}
registerProcessor('pcm-capture', PcmCapture)
