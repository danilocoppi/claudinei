import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { desktopEnv } from '../localApps.js'

// Same stdin/stdout protocol as the other local workers, including in pkg.
// Bound the size of the attention matrix for long recordings. Prefer cutting
// at a quiet 200 ms interval between 7 and 12 seconds. If speech continues,
// wait for a pause for up to 30 seconds before forcing a split.
const program = String.raw`
import json, sys, wave
import numpy as np
import onnx_asr
import onnxruntime as rt

options = rt.SessionOptions()
options.intra_op_num_threads = 4
options.inter_op_num_threads = 1
options.add_session_config_entry('session.intra_op.allow_spinning', '0')
model = onnx_asr.load_model('nemo-conformer-tdt', sys.argv[1], quantization='int8',
                            providers=['CPUExecutionProvider'], sess_options=options)

def chunks(samples):
    frame = 3200
    while len(samples) > 12 * 16000:
        end = min(150, len(samples) // frame)
        window = samples[35 * frame:end * frame].reshape(-1, frame)
        power = np.mean(window * window, axis=1)
        quiet = np.flatnonzero(power < 1e-5)
        if not len(quiet) and len(samples) <= 30 * 16000:
            break
        index = quiet[0] if len(quiet) else np.argmin(power)
        cut = (35 + int(index)) * frame + frame // 2
        yield samples[:cut]
        samples = samples[cut:]
    if len(samples):
        yield samples

print(json.dumps(dict(type='ready')), flush=True)
for line in sys.stdin:
    req = json.loads(line)
    try:
        with wave.open(req['wav'], 'rb') as wav:
            if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, 16000):
                raise ValueError('expected 16 kHz mono PCM16')
            samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype='<i2')
        parts = (model.recognize(chunk, sample_rate=16000).strip()
                 for chunk in chunks(samples.astype(np.float32) / 32768))
        print(json.dumps(dict(id=req['id'], text=' '.join(filter(None, parts)))), flush=True)
    except Exception as error:
        print(json.dumps(dict(id=req['id'], error=type(error).__name__)), flush=True)
`

export function tagarelaBackend(speechDir: string) {
  const root = resolve(speechDir, 'tagarela-v2')
  const python = join(root, 'env/bin/python')
  const model = join(root, 'model')
  const files = ['config.json', 'vocab.txt', 'nemo128.onnx', 'encoder-model.int8.onnx', 'decoder_joint-model.int8.onnx']
  return {
    installed: () => existsSync(python) && files.every(name => existsSync(join(model, name))),
    spawn: () => spawn(python, ['-I', '-u', '-c', program, model], {
      cwd: root,
      env: { ...desktopEnv(), PKG_EXECPATH: '', HF_HUB_OFFLINE: '1', OPENBLAS_NUM_THREADS: '1' },
    }),
  }
}
