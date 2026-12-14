import {dispatch} from '../dispatch.mjs';
export const config={api:{bodyParser:false}};
export default function handler(req,res){return dispatch('/api/providers',req,res);}
