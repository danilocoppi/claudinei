declare module '@ennuicastr/webrtcvad.js/webrtcvad.asm.js' {
  export default function init(): Promise<{
    Create(): number
    Init(handle: number): number
    set_mode(handle: number, mode: number): number
    Process(handle: number, sampleRate: number, samples: number, length: number): number
    Free(handle: number): void
    malloc(bytes: number): number
    free(address: number): void
    heap: Uint8Array
  }>
}
