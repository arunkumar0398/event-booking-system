import test from 'node:test';
import assert from 'node:assert/strict';
import {sendEmail} from '../src/mail.js';

const job={id:'job-1',recipient:'customer@example.invalid',subject:'Event updated',body:'Venue changed'};
const env={EMAIL_FROM:'sender@example.invalid',SENDGRID_API_KEY:'sg-test',RESEND_API_KEY:'re-test'};
test('Resend remains default and retains the provider idempotency key',async()=>{
  await sendEmail(job,env,async(url,opts)=>{
    assert.equal(url,'https://api.resend.com/emails');
    assert.equal(opts.headers.Authorization,'Bearer re-test');
    assert.equal(opts.headers['Idempotency-Key'],job.id);
    assert.deepEqual(JSON.parse(opts.body).to,[job.recipient]);
    return new Response(null,{status:200});
  });
});
test('SendGrid submits one recipient per job and honors throttling',async()=>{
  const config={...env,EMAIL_PROVIDER:'sendgrid'};
  for(const subject of ['Booking confirmed','Event updated']){
    await sendEmail({...job,subject},config,async(url,opts)=>{
      assert.equal(url,'https://api.sendgrid.com/v3/mail/send');
      assert.equal(opts.headers.Authorization,'Bearer sg-test');
      assert.deepEqual(JSON.parse(opts.body),{from:{email:env.EMAIL_FROM},
        personalizations:[{to:[{email:job.recipient}]}],subject,
        content:[{type:'text/plain',value:job.body}],custom_args:{job_id:job.id}});
      return new Response(null,{status:202});
    });
  }
  await assert.rejects(sendEmail(job,config,async()=>new Response(null,{status:429,headers:{'Retry-After':'120'}})),{retrySeconds:120});
  await assert.rejects(sendEmail(job,{...config,SENDGRID_API_KEY:''},()=>assert.fail()),/configuration missing/);
});
