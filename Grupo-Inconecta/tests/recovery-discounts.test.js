import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {samplePix} from './pixFixture.js';

const dir=await mkdtemp(path.join(tmpdir(),'inconecta-v012-'));
const env={...process.env,NODE_ENV:'test',TURSO_DATABASE_URL:'file:'+path.join(dir,'test.db'),TURSO_AUTH_TOKEN:'',JWT_SECRET:randomBytes(40).toString('hex'),
  BREVO_API_KEY:'brevo-key-test',BREVO_FROM_EMAIL:'acesso@exemplo.com',BREVO_FROM_NAME:'Grupo Inconecta',APP_ORIGIN:'https://inconecta.exemplo.com',
  ADMIN_NOME:'Administrador Teste',ADMIN_EMAIL:'administrador@inconecta.test',ADMIN_PASSWORD:'SenhaAdmin2026!Sim'};
for(const script of ['scripts/migrate.js','scripts/bootstrap-admin.js']){
 const r=spawnSync(process.execPath,[script],{cwd:process.cwd(),env,encoding:'utf8'});
 assert.equal(r.status,0,r.stderr+'\n'+r.stdout);
}
Object.assign(process.env,env);
const {createApp}=await import('../server.js');
const {one,execute,closeTursoClient}=await import('../src/db/client.js');
const originalFetch=globalThis.fetch;
const emails=[];
globalThis.fetch=async(url,options)=>{
 if(url==='https://api.brevo.com/v3/smtp/email'){
  assert.equal(options.headers['api-key'],'brevo-key-test');
  assert.equal(options.headers['Content-Type'],'application/json');
  emails.push(JSON.parse(options.body));return new Response(JSON.stringify({messageId:'email-teste'}),{status:201,headers:{'Content-Type':'application/json'}});
 }
 return originalFetch(url,options);
};
const srv=createApp().listen(0);
await new Promise(ok=>srv.once('listening',ok));
const base='http://127.0.0.1:'+srv.address().port;
async function call(session,method,url,body,status=200){
 const headers={};if(session.cookie)headers.Cookie=session.cookie;
 if(method!=='GET')headers['Content-Type']='application/json';
 const res=await fetch(base+'/api'+url,{method,headers,body:method==='GET'?undefined:JSON.stringify(body??{})});
 const cookie=res.headers.get('set-cookie');if(cookie)session.cookie=cookie.split(';')[0];
 const data=await res.json();assert.equal(res.status,status,method+' '+url+': '+JSON.stringify(data));return data;
}
try{
 await test('recuperação usa link único, revoga sessões e rejeita token reutilizado ou expirado',async()=>{
  const admin={};await call(admin,'POST','/auth/login',{email:env.ADMIN_EMAIL,senha:env.ADMIN_PASSWORD});
  const origCookie=admin.cookie;
  const notFound=await call({},'POST','/auth/recuperar-senha',{email:'naoexiste@exemplo.com'});
  assert.equal(emails.length,0);
  const found=await call({},'POST','/auth/recuperar-senha',{email:env.ADMIN_EMAIL});
  assert.equal(found.message,notFound.message);
  assert.equal(emails.length,1);
  assert.deepEqual(emails[0].sender,{email:env.BREVO_FROM_EMAIL,name:env.BREVO_FROM_NAME});
  assert.deepEqual(emails[0].to,[{email:env.ADMIN_EMAIL}]);
  assert.ok(emails[0].htmlContent.includes("Criar nova senha"));
  const link=emails[0].textContent.match(/https:\/\/[^\s]+/)[0];
  const token=link.split('/').at(-1);
  assert.match(token,/^[a-f0-9]{64}$/);assert.ok(!JSON.stringify(found).includes(token));
  await call({},'POST','/auth/redefinir-senha',{token,novaSenha:'SenhaNova2026!Segura'});
  await call({},'POST','/auth/redefinir-senha',{token,novaSenha:'OutraSenha2026!Segura'},400);
  await call({cookie:origCookie},'GET','/auth/me',null,401);
  await call({},'POST','/auth/login',{email:env.ADMIN_EMAIL,senha:env.ADMIN_PASSWORD},401);
  await call({},'POST','/auth/login',{email:env.ADMIN_EMAIL,senha:'SenhaNova2026!Segura'});
  // Gera outro token com prazo já ultrapassado para testar a expiração.
  await execute("UPDATE recuperacoes_senha SET criado_em=datetime('now','-10 minutes') WHERE usuario_id=(SELECT id FROM usuarios WHERE email=?)",[env.ADMIN_EMAIL]);
  await call({},'POST','/auth/recuperar-senha',{email:env.ADMIN_EMAIL});
  assert.equal(emails.length,2);
  const token2=emails[1].textContent.match(/https:\/\/[^\s]+/)[0].split('/').at(-1);
  await execute("UPDATE recuperacoes_senha SET expira_em='2000-01-01T00:00:00.000Z' WHERE token_hash=(SELECT token_hash FROM recuperacoes_senha WHERE usado_em IS NULL LIMIT 1)");
  await call({},'POST','/auth/redefinir-senha',{token:token2,novaSenha:'OutraSenha2026!Segura'},400);
 });
 await test('desconto fica registrado sem modificar cobrança original, e relatórios somam o líquido',async()=>{
  const admin={};await call(admin,'POST','/auth/login',{email:env.ADMIN_EMAIL,senha:'SenhaNova2026!Segura'});
  await call(admin,'PATCH','/admin/configuracoes',{mensalidadeCentavos:10000,adesaoCentavos:20000,diaVencimento:10,toleranciaDias:5,nomeRecebedor:'Grupo Inconecta',pixMensalidade:samplePix('100.00'),pixAdesao:samplePix('200.00')});
  const created=await call(admin,'POST','/admin/membros',{nome:'Teste Desconto',email:'desconto@inconecta.test',telefone:'41999998888',empresa:'Empresa Desconto',ramo:'Tecnologia'},201);
  const charge=await one('SELECT id,valor_centavos FROM cobrancas WHERE membro_id=?',[created.id]);
  assert.equal(Number(charge.valor_centavos),20000);
  await call(admin,'POST','/admin/cobrancas/'+charge.id+'/confirmar',{descontoCentavos:20001},400);
  await call(admin,'POST','/admin/cobrancas/'+charge.id+'/confirmar',{descontoCentavos:2500,descontoMotivo:'Desconto especial de adesão'});
  const row=await one('SELECT status,valor_centavos,desconto_centavos,desconto_motivo,valor_recebido_centavos FROM cobrancas WHERE id=?',[charge.id]);
  assert.equal(row.status,'PAGO');assert.equal(Number(row.valor_centavos),20000);
  assert.equal(Number(row.desconto_centavos),2500);assert.equal(Number(row.valor_recebido_centavos),17500);
  await call(admin,'POST','/admin/cobrancas/'+charge.id+'/confirmar',{},409);
  const caixa=await call(admin,'GET','/admin/relatorios/caixa');
  assert.ok(caixa.items.some(x=>x.receitasCentavos===17500&&x.descontosCentavos===2500));
  const dash=await call(admin,'GET','/admin/dashboard');
  assert.equal(Number(dash.indicadores.receitas_mes),17500);
  const members=await call(admin,'GET','/admin/relatorios/membros');
  assert.equal(Number(members.items.find(x=>x.id===created.id).total_pago_centavos),17500);
  // Sem motivo, desconto parcial continua válido.
  const parcial=await call(admin,'POST','/admin/membros',{nome:'Teste Sem Motivo',email:'sem-motivo@inconecta.test',telefone:'41999998887',empresa:'Empresa Sem Motivo',ramo:'Tecnologia'},201);
  const parcialCharge=await one('SELECT id,valor_centavos FROM cobrancas WHERE membro_id=?',[parcial.id]);
  await call(admin,'POST','/admin/cobrancas/'+parcialCharge.id+'/confirmar',{descontoCentavos:3000});
  const parcialRow=await one('SELECT desconto_centavos,desconto_motivo,valor_recebido_centavos FROM cobrancas WHERE id=?',[parcialCharge.id]);
  assert.equal(Number(parcialRow.desconto_centavos),3000);
  assert.equal(parcialRow.desconto_motivo,'');
  assert.equal(Number(parcialRow.valor_recebido_centavos),17000);
  // Isenção integral (100%) sem motivo: quita, ativa, mas não gera receita.
  const isento=await call(admin,'POST','/admin/membros',{nome:'Teste Isento',email:'isento@inconecta.test',telefone:'41999998886',empresa:'Empresa Isenta',ramo:'Tecnologia'},201);
  const chargeIsento=await one('SELECT id,valor_centavos FROM cobrancas WHERE membro_id=?',[isento.id]);
  const quitacao=await call(admin,'POST','/admin/cobrancas/'+chargeIsento.id+'/confirmar',{descontoCentavos:20000});
  assert.match(quitacao.message,/isenção integral/i);
  const rowIsento=await one('SELECT status,valor_centavos,desconto_centavos,desconto_motivo,valor_recebido_centavos FROM cobrancas WHERE id=?',[chargeIsento.id]);
  assert.equal(rowIsento.status,'PAGO');assert.equal(Number(rowIsento.valor_centavos),20000);
  assert.equal(Number(rowIsento.desconto_centavos),20000);assert.equal(rowIsento.desconto_motivo,'');
  assert.equal(Number(rowIsento.valor_recebido_centavos),0);
  const memberIsento=await one('SELECT status FROM membros WHERE id=?',[isento.id]);
  assert.equal(memberIsento.status,'ATIVO');
  const caixaIsencao=await call(admin,'GET','/admin/relatorios/caixa');
  assert.equal(caixaIsencao.items.reduce((sum,row)=>sum+row.receitasCentavos,0),34500);
  assert.equal(caixaIsencao.items.reduce((sum,row)=>sum+row.descontosCentavos,0),25500);
  const dashIsencao=await call(admin,'GET','/admin/dashboard');
  assert.equal(Number(dashIsencao.indicadores.receitas_mes),34500);
  const membersIsencao=await call(admin,'GET','/admin/relatorios/membros');
  assert.equal(Number(membersIsencao.items.find(x=>x.id===isento.id).total_pago_centavos),0);
 });
}finally{
 globalThis.fetch=originalFetch;
 await new Promise(resolve=>srv.close(resolve));
 await closeTursoClient();
 await rm(dir,{recursive:true,force:true});
}
