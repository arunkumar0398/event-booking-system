// Set BASE_URL, ORGANIZER_EMAIL, ORGANIZER_PASSWORD, CUSTOMER_EMAIL and CUSTOMER_PASSWORD.
const {BASE_URL,ORGANIZER_EMAIL,ORGANIZER_PASSWORD,CUSTOMER_EMAIL,CUSTOMER_PASSWORD}=process.env;
if(![BASE_URL,ORGANIZER_EMAIL,ORGANIZER_PASSWORD,CUSTOMER_EMAIL,CUSTOMER_PASSWORD].every(Boolean)) throw new Error('Missing configuration');
async function call(path,method='GET',body,token,key){
 const r=await fetch(BASE_URL+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(key?{'Idempotency-Key':key}:{})},...(body?{body:JSON.stringify(body)}:{})});
 const data=await r.json();
 if(!r.ok) throw new Error(path+' returned '+r.status);
 return data;
}
const health=await call('/health');
const org=(await call('/api/auth/login','POST',{email:ORGANIZER_EMAIL,password:ORGANIZER_PASSWORD})).token;
const customer=(await call('/api/auth/login','POST',{email:CUSTOMER_EMAIL,password:CUSTOMER_PASSWORD})).token;
const event=await call('/api/events','POST',{title:'Demo event '+new Date().toISOString(),starts_at:new Date(Date.now()+86400000).toISOString(),capacity:10},org);
const key=crypto.randomUUID();
const booking=await call('/api/events/'+event.id+'/bookings','POST',{quantity:1},customer,key);
const retry=await call('/api/events/'+event.id+'/bookings','POST',{quantity:1},customer,key);
if(booking.id!==retry.id)throw new Error('Idempotency failed');
await call('/api/events/'+event.id,'PATCH',{title:'Updated demo event'},org);
console.log({health,eventId:event.id,bookingId:booking.id,retryMatches:true,update:'accepted',emailReceipt:'verify in inbox'});
