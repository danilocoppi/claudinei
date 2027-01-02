// Conservar os argumentos originais, inclusive para a conferência de licença.
export function kimiInput(args:any){
  return typeof args?.path==='string'&&!args.file_path?{...args,file_path:args.path}:args
}
