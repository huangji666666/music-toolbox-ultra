import {build} from 'esbuild';
import {readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const dir=fileURLToPath(new URL('.',import.meta.url));
const licenses=await Promise.all(['react','react-dom','scheduler'].map(async name=>name+'\n'+await readFile(new URL(`node_modules/${name}/LICENSE`,import.meta.url),'utf8')));
await build({absWorkingDir:dir,entryPoints:['glass.jsx'],loader:{'.glsl':'text','.css':'text'},outfile:'../../liquid-glass.js',bundle:true,minify:true,format:'iife',target:'es2020',define:{'process.env.NODE_ENV':'"production"'},banner:{js:'/*! '+licenses.join('\n')+' */'}});
