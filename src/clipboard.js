import {spawnSync} from 'node:child_process';

// Clipboard tools receive only the shared Markdown, never local excerpts.
export function copyMarkdown(body,{platform=process.platform,wayland=Boolean(process.env.WAYLAND_DISPLAY),run=spawnSync}={}){
  const x11=[['xclip',['-selection','clipboard']],['xsel',['--clipboard','--input']]];
  const candidates=platform==='darwin'?[['pbcopy',[]]]:platform==='win32'?[['clip.exe',[]]]:
    platform==='linux'?(wayland?[['wl-copy',[]],...x11]:[...x11,['wl-copy',[]]]):[];
  const input=platform==='win32'?Buffer.from('\uFEFF'+body,'utf16le'):Buffer.from(body,'utf8');
  for(const [command,args] of candidates){
    const result=run(command,args,{input,stdio:['pipe','ignore','ignore'],timeout:3000,killSignal:'SIGKILL',windowsHide:true});
    if(!result.error&&result.status===0)return true;
  }
  return false;
}
