export function mailConfig(env=process.env) {
  const provider=env.EMAIL_PROVIDER || 'resend';
  if(!['resend','sendgrid'].includes(provider)) throw Error('Unsupported EMAIL_PROVIDER');
  const key=provider==='sendgrid'?env.SENDGRID_API_KEY:env.RESEND_API_KEY;
  const from=env.EMAIL_FROM?.trim();
  if(!key || !from) throw Error('Email configuration missing');
  if(provider==='sendgrid' && !/^[^\s<>@]+@[^\s<>@]+$/.test(from))
    throw Error('SendGrid requires a bare verified sender address');
  return {provider,key,from};
}

export async function sendEmail(job,env=process.env,send=fetch) {
  const {provider,key,from}=mailConfig(env);
  const headers={Authorization:'Bearer '+key,'Content-Type':'application/json'};
  let url,body;
  if(provider==='sendgrid'){
    url='https://api.sendgrid.com/v3/mail/send';
    body={personalizations:[{to:[{email:job.recipient}]}],from:{email:from},
      subject:job.subject,content:[{type:'text/plain',value:job.body}],
      custom_args:{job_id:job.id}};
  } else {
    url='https://api.resend.com/emails';
    headers['Idempotency-Key']=job.id;
    body={from,to:[job.recipient],subject:job.subject,text:job.body};
  }
  const response=await send(url,{method:'POST',headers,body:JSON.stringify(body),
    redirect:'error',signal:AbortSignal.timeout(10000)});
  await response.body?.cancel().catch(()=>{});
  if(!response.ok){
    const error=Error('Email provider HTTP '+response.status);
    const retry=response.headers.get('retry-after');
    if(response.status===429 && retry){
      const seconds=/^\d+$/.test(retry)?Number(retry):(Date.parse(retry)-Date.now())/1000;
      if(Number.isFinite(seconds)) error.retrySeconds=Math.min(86400,Math.ceil(seconds));
    }
    throw error;
  }
}
