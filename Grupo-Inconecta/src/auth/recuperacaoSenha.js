import bcrypt from 'bcryptjs';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {one,transaction} from '../db/client.js';
import {AppError,fail} from '../lib/errors.js';
import {email,str} from '../lib/validation.js';
import {validatePassword} from './passwordPolicy.js';
import {audit} from '../lib/audit.js';
import {clearSession} from './session.js';

const DURATION_MS=30*60*1000;
const GENERIC='Se houver uma conta ativa com esse e-mail, enviaremos instruções para redefinir a senha.';
const HASH=token=>createHash('sha256').update(token).digest('hex');
// Este limitador cobre tentativas inválidas no processo do Render. Para contas existentes,
// a limitação adicional fica no Turso e funciona entre reinicializações/instâncias.
const attempts=new Map();
const attemptsByIp=new Map();
function allowRequest(ip,mail){
 const now=Date.now(),ipKey=String(ip).slice(0,64),key=`${ipKey}:${mail}`,x=attempts.get(key);
 // Limita também solicitações para muitos e-mails diferentes pelo mesmo IP.
 const fromIp=attemptsByIp.get(ipKey);
 if(fromIp&&fromIp.until>now&&fromIp.count>=20)throw new AppError('Muitas solicitações. Tente novamente mais tarde.',429);
 if(!fromIp||fromIp.until<=now)attemptsByIp.set(ipKey,{count:1,until:now+60*60*1000});else fromIp.count++;
 if(attempts.size>2000)for(const [k,v] of attempts)if(v.until<now)attempts.delete(k);
 if(attemptsByIp.size>2000)for(const [k,v] of attemptsByIp)if(v.until<now)attemptsByIp.delete(k);
 // Evita crescimento indefinido de mapas sob tráfego anormal.
 if(attempts.size>5000)attempts.delete(attempts.keys().next().value);
 if(attemptsByIp.size>5000)attemptsByIp.delete(attemptsByIp.keys().next().value);
 if(x&&x.until>now&&x.count>=4)throw new AppError('Muitas solicitações. Tente novamente mais tarde.',429);
 if(!x||x.until<=now)attempts.set(key,{until:now+60*60*1000,count:1});else x.count++;
}
function origin(){
 const raw=process.env.APP_ORIGIN?.trim() || (process.env.RENDER==='true'?process.env.RENDER_EXTERNAL_URL?.trim():'');
 if(!raw || !/^https:\/\//.test(raw) && process.env.NODE_ENV==='production')throw new AppError('Endereço público de recuperação não configurado.',503);
 return raw || 'http://localhost:3000';
}
// API transacional HTTPS do Brevo (sem pacote adicional).
export async function sendRecoveryEmail(address,link){
 const apiKey=process.env.BREVO_API_KEY?.trim();
 const fromEmail=process.env.BREVO_FROM_EMAIL?.trim();
 const fromName=process.env.BREVO_FROM_NAME?.trim() || 'Grupo Inconecta';
 if(!apiKey||!fromEmail)throw new AppError('O envio de e-mails ainda não foi configurado. Contate a administração.',503);
 const response=await fetch('https://api.brevo.com/v3/smtp/email',{
  method:'POST',headers:{'api-key':apiKey,'Content-Type':'application/json','Accept':'application/json'},
  signal:AbortSignal.timeout(10000),
  body:JSON.stringify({
   sender:{email:fromEmail,name:fromName},to:[{email:address}],
   subject:'Grupo Inconecta — redefinição de senha',
   textContent:`Recebemos um pedido de redefinição de senha.\n\nAcesse este link para criar uma nova senha (válido por 30 minutos):\n${link}\n\nSe não solicitou a alteração, ignore esta mensagem.`,
   htmlContent:`<div style="font-family:Arial,sans-serif;color:#18263c;max-width:540px"><h2>Redefina sua senha</h2><p>Recebemos uma solicitação para sua conta do Grupo Inconecta.</p><p><a href="${link}" style="display:inline-block;background:#5635cb;color:white;padding:14px 20px;border-radius:7px;text-decoration:none">Criar nova senha</a></p><p>O link é válido por 30 minutos e só pode ser utilizado uma vez.</p><p>Se não solicitou a alteração, ignore este e-mail.</p></div>`
  })
 });
 if(!response.ok)throw new AppError('Não foi possível enviar o e-mail de recuperação. Contate a administração.',503);
}
export async function solicitarRecuperacao(req,res){
 const mail=email(req.body?.email);allowRequest(req.ip,mail);
 if(!process.env.BREVO_API_KEY?.trim()||!process.env.BREVO_FROM_EMAIL?.trim())throw new AppError('A recuperação por e-mail ainda não está configurada. Contate a administração.',503);
 const user=await one(`SELECT u.id FROM usuarios u LEFT JOIN membros m ON m.usuario_id=u.id
  WHERE u.email=? COLLATE NOCASE AND u.ativo=1 AND (u.perfil='ADMIN' OR (m.id IS NOT NULL AND m.status<>'INATIVO'))`,[mail]);
 if(!user)return res.json({message:GENERIC});
 // Controle durável por usuário para manter o consumo baixo e evitar e-mails repetidos.
 const last=await one('SELECT criado_em FROM recuperacoes_senha WHERE usuario_id=? ORDER BY criado_em DESC LIMIT 1',[user.id]);
 if(last && Date.now()-Date.parse(String(last.criado_em).replace(' ','T')+'Z')<2*60*1000)return res.json({message:GENERIC});
 const recent=await one("SELECT COUNT(*) AS total FROM recuperacoes_senha WHERE usuario_id=? AND criado_em>=datetime('now','-1 day')",[user.id]);
 if(Number(recent?.total)>=5)return res.json({message:GENERIC});
 const token=randomBytes(32).toString('hex'),id=randomUUID(),expires=new Date(Date.now()+DURATION_MS).toISOString();
 await transaction(async tx=>{
  await tx.execute({sql:'DELETE FROM recuperacoes_senha WHERE usuario_id=? AND usado_em IS NULL',args:[user.id]});
  await tx.execute({sql:'INSERT INTO recuperacoes_senha (id,usuario_id,token_hash,expira_em) VALUES (?,?,?,?)',args:[id,user.id,HASH(token),expires]});
 });
 const link=new URL(origin());link.hash='/redefinir-senha/'+token;
 try{await sendRecoveryEmail(mail,link.toString());}
 catch(err){
  await transaction(async tx=>{await tx.execute({sql:'DELETE FROM recuperacoes_senha WHERE id=?',args:[id]});}).catch(()=>{});
  // Não diferenciar contas existentes e inexistentes por erro de entrega.
  console.warn('Falha no envio do e-mail de recuperação:',err.message);
 }
 res.json({message:GENERIC});
}
export async function redefinirSenha(req,res){
 const token=str(req.body?.token,'Link de recuperação',{min:64,max:64});
 fail(/^[a-f0-9]{64}$/.test(token),'Link inválido ou expirado.',400);
 const senha=validatePassword(req.body?.novaSenha),hashSenha=await bcrypt.hash(senha,12),tokenHash=HASH(token),now=new Date().toISOString();
 await transaction(async tx=>{
  const current=(await tx.execute({sql:`SELECT t.id,t.usuario_id,u.ativo,u.perfil,m.status AS membro_status
   FROM recuperacoes_senha t JOIN usuarios u ON u.id=t.usuario_id
   LEFT JOIN membros m ON m.usuario_id=u.id WHERE t.token_hash=? AND t.usado_em IS NULL AND t.expira_em>?`,args:[tokenHash,now]})).rows[0];
  fail(current&&current.ativo&&(current.perfil==='ADMIN'||(current.membro_status&&current.membro_status!=='INATIVO')),'Link inválido ou expirado.',400);
  const consumed=await tx.execute({sql:'UPDATE recuperacoes_senha SET usado_em=? WHERE id=? AND usado_em IS NULL AND expira_em>?',args:[now,current.id,now]});
  fail(Number(consumed.rowsAffected)===1,'Link já utilizado ou expirado.',409);
  await tx.execute({sql:'UPDATE usuarios SET senha_hash=?,troca_senha_obrigatoria=0,versao_autenticacao=versao_autenticacao+1 WHERE id=?',args:[hashSenha,current.usuario_id]});
  await tx.execute({sql:'DELETE FROM recuperacoes_senha WHERE usuario_id=? AND id<>?',args:[current.usuario_id,current.id]});
  await audit(tx,current.usuario_id,'SENHA_RECUPERADA','usuarios',current.usuario_id);
 });
 clearSession(res);res.json({message:'Senha atualizada. Faça login com a nova senha.'});
}
