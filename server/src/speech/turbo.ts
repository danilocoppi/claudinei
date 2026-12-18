import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { desktopEnv } from '../localApps.js'

// Embedded so the packaged server and the source build run identical code.
// No path or language from a request is interpolated into the program.
const program = String.raw`
import json, sys, wave
import numpy as np
from faster_whisper import WhisperModel

model = WhisperModel(sys.argv[1], device='cuda', compute_type='float16',
                     cpu_threads=2, local_files_only=True)
print(json.dumps(dict(type='ready')), flush=True)
for line in sys.stdin:
    req = json.loads(line)
    try:
        with wave.open(req['wav'], 'rb') as wav:
            if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, 16000):
                raise ValueError('expected 16 kHz mono PCM16')
            samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype='<i2')
        language = req.get('language', 'auto')
        segments, _ = model.transcribe(samples.astype(np.float32) / 32768,
            language=None if language == 'auto' else language,
            beam_size=1, temperature=0.0, condition_on_previous_text=False)
        text = ' '.join(s.text.strip() for s in segments).strip()
        print(json.dumps(dict(id=req['id'], text=text)), flush=True)
    except Exception as error:
        print(json.dumps(dict(id=req['id'], error=type(error).__name__)), flush=True)
`

const smi = '/usr/bin/nvidia-smi'
export function turboBackend(speechDir: string) {
  const root = resolve(speechDir, 'turbo')
  const python = join(root, 'env/bin/python')
  const libs = join(root, 'env/lib/python3.12/site-packages/nvidia')
  const model = join(root, 'model')
  const env = desktopEnv()
  return {
    installed: () => process.platform === 'linux' &&
      [smi, python, ...['model.bin', 'config.json', 'tokenizer.json', 'vocabulary.json', 'preprocessor_config.json']
        .map(name => join(model, name))].every(path => existsSync(path)),
    async available(loaded: boolean) {
      // Respect CUDA visibility. Do not select a different device on behalf of the user.
      const gpu = env.CUDA_VISIBLE_DEVICES?.split(',')[0] ?? '0'
      if (!/^(\d+|GPU-[a-fA-F0-9-]+)$/.test(gpu)) return false
      try {
        const { stdout } = await promisify(execFile)(smi, [
          '-i', gpu, '--query-gpu=memory.free,utilization.gpu', '--format=csv,noheader,nounits',
        ], { timeout: 1200, env })
        const [free, load] = stdout.trim().split(',').map(Number)
        return free >= (loaded ? 512 : 2560) && load < 90
      } catch { return false }
    },
    spawn: () => spawn(python, ['-I', '-u', '-c', program, model], {
      cwd: root,
      env: {
        ...env, PKG_EXECPATH: '', HF_HUB_OFFLINE: '1',
        LD_LIBRARY_PATH: [join(libs, 'cudnn/lib'), join(libs, 'cublas/lib'), env.LD_LIBRARY_PATH].filter(Boolean).join(':'),
      },
    }),
  }
}
