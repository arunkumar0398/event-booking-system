import {mailConfig} from './mail.js';
import {pool} from './db.js';
import {createHmac} from 'node:crypto';
// Opt in with VERIFY_EMAIL_TO set to an allowed test inbox. Uses one shared event marker.
export async function verifyEmail(){
 const email=process.env.VERIFY_EMAIL_TO;
 if(!email)return;
 mailConfig();
 if(!process.env.SEED_EMAIL||!process.env.SEED_PASSWORD)throw new Error('Verification configuration missing');
 const marker='Email delivery verification';
 const exists=await pool.query('SELECT id FROM events WHERE title IN ($1,$2) LIMIT 1',[marker,marker+' updated']);
 if(exists.rowCount){console.log('Email verification already created');return;}
 const password=createHmac('sha256',process.env.JWT_SECRET).update('verification:'+email).digest('hex');
 const base='http://127.0.0.1:'+(process.env.PORT||3000);
 async function call(path,method,body,token){
  const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
  if(!r.ok)throw new Error(path+' HTTP '+r.status);
  return r.json();
 }
 const org=(await call('/api/auth/login','POST',{email:process.env.SEED_EMAIL,password:process.env.SEED_PASSWORD})).token;
 let customer;
 try{customer=(await call('/api/auth/login','POST',{email,password})).token;}
 catch{await call('/api/auth/register','POST',{email,password});customer=(await call('/api/auth/login','POST',{email,password})).token;}
 const event=await call('/api/events','POST',{title:marker,starts_at:new Date(Date.now()+86400000).toISOString(),capacity:2},org);
 await call('/api/events/'+event.id+'/bookings','POST',{quantity:1},customer);
 await call('/api/events/'+event.id,'PATCH',{title:marker+' updated'},org);
 console.log('Email verification requests queued for event '+event.id);
}
