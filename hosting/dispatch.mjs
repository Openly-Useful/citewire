import * as store from '@vercel/blob';
import {createHosted} from './entry.mjs';
let handler;
export function dispatch(path,req,res){
 try { handler??=createHosted({env:process.env,store}); }
 catch { res.setHeader('Cache-Control','no-store');res.statusCode=503;res.end();return; }
 return handler(path,req,res);
}
