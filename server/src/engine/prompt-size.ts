import {UserError} from '../user-error.js'

import {exceedsPromptLimit} from '../../../shared/prompt-size.js'

export function checkPrompt(text:string,engine?:string){
  if(exceedsPromptLimit(text,engine))
    throw new UserError('message_too_long','Mensagem grande demais. Envie o conteúdo como arquivo.')
}
