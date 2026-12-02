# Grupo Inconecta — ESTELA v0.12.1

Base: v0.12.0 (derivada do ZIP fornecido pelo usuário). Esta atualização troca o envio de e-mails do Resend para o Brevo e flexibiliza os descontos.

## Recuperação de senha: Brevo

O login mantém **Esqueci minha senha** e as proteções da versão anterior: link com token aleatório válido por 30 minutos, uso único, limites de solicitação, resposta genérica e revogação de sessões anteriores após a troca.

A entrega usa a **API HTTPS transacional do Brevo**, sem SMTP e sem dependências npm adicionais. Endpoint `POST https://api.brevo.com/v3/smtp/email`, autenticado pelo cabeçalho `api-key`; corpo com `sender`, `to`, `subject`, `textContent` e `htmlContent`.

### Preparação no Brevo

1. Crie/accesse uma conta no https://app.brevo.com/.
2. Em **Configurações → Remetentes, domínios e IPs**, verifique o endereço remetente e autentique o domínio quando aplicável. O endereço em `BREVO_FROM_EMAIL` deve estar autorizado na conta Brevo.
3. Em **SMTP & API → API Keys**, crie/copiei uma **chave de API v3**. Não confunda com uma senha/chave SMTP.
4. No Render, abra o serviço → **Environment** e configure:

| Variável | Exemplo | Observação |
|---|---|---|
| `BREVO_API_KEY` | `xkeysib-...` | Segredo; somente nas variáveis do Render, nunca no GitHub. |
| `BREVO_FROM_EMAIL` | `acesso@seudominio.com.br` | Apenas endereço de e-mail autorizado no Brevo, sem `< >`. |
| `BREVO_FROM_NAME` | `Grupo Inconecta` | Opcional. Nome exibido para o destinatário. |

Remova `RESEND_API_KEY` e `RESEND_FROM_EMAIL` das variáveis antigas, caso existam; não são utilizadas nesta versão. **Não altere** `JWT_SECRET`, `TURSO_DATABASE_URL` nem `TURSO_AUTH_TOKEN`.

A URL do link de redefinição usa `APP_ORIGIN` ou, no domínio padrão do Render, `RENDER_EXTERNAL_URL` (automático). Se tiver domínio próprio, configure `APP_ORIGIN=https://seu-dominio.com.br`.

**Teste pós-implantação:** solicite redefinição para uma conta de teste com e-mail real, verifique o recebimento (inclusive spam), redefina a senha e valide login com a nova senha. O envio real depende de credenciais Brevo e não foi executado neste ambiente. Se a entrega falhar, veja os logs do Render e os logs transacionais do Brevo; a resposta na tela é genérica para não revelar contas cadastradas.

Referências: https://developers.brevo.com/reference/send-transac-email e https://developers.brevo.com/docs/getting-started-with-senders-and-domains

## Descontos e isenção integral

Administração → Pendências → **Marcar como pago** → **Confirmar pagamento ou isenção**:

- `Desconto concedido (R$)`: aceita de **0% a 100%** do valor original da cobrança, inclusive o total.
- `Motivo do desconto`: **opcional**; quando preenchido, limitado a 240 caracteres.
- A interface calcula o valor efetivamente recebido em tempo real.
- Ao registrar desconto de **100%**, a cobrança é **quitada**, o membro segue o fluxo normal de ativação/próximo vencimento, o valor recebido registrado é **R$ 0,00** e o desconto integral aparece nos indicadores de descontos. **Não há entrada de caixa** por essa cobrança.
- O valor original é mantido; desconto, motivo opcional e valor recebido são armazenados separadamente. As operações continuam auditadas.
- O código Pix existente **não muda**; confirme valores parciais somente depois de conferir o crédito correspondente no banco. Com 100%, não é necessário confirmar crédito bancário.

O sistema já possuía `valor_recebido_centavos` e `desconto_centavos` no banco (migration 006). **Não existe migration nova específica da v0.12.1**.

## Implantação no Render

Se a migration `006_recuperacao_senha_descontos.sql` **já foi aplicada**, não há nada a migrar. Caso contrário, antes de publicar, na pasta do projeto e com o `.env` apontando para o Turso usado no Render, execute:

```bash
npm install
npm run db:migrate
npm run db:check
npm test
npm run check:syntax
```

Atualize os arquivos no GitHub, preservando a raiz `Grupo-Inconecta/` se ela for o `Root Directory` configurado no Render. **Não envie `.env` nem `node_modules`.** No Render, configure as variáveis Brevo e faça **Manual Deploy → Deploy latest commit**. Após a publicação, atualize o navegador com Ctrl + F5.

## Validação

- 54 testes automatizados aprovados (incluindo teste integrado com API Brevo simulada, descontos sem motivo e isenção de 100%, caixa e relatórios).
- `npm run check:syntax`: aprovado.
- Envio para conta Brevo real e deploy real não realizados: exigem credenciais e acesso do usuário.
