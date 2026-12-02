-- v0.12.0: migration aditiva, mantém cobranças e contas preexistentes.
CREATE TABLE IF NOT EXISTS recuperacoes_senha (
 id TEXT PRIMARY KEY NOT NULL,
 usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
 token_hash TEXT NOT NULL UNIQUE,
 expira_em TEXT NOT NULL,
 usado_em TEXT,
 criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS recuperacoes_usuario_criado_idx ON recuperacoes_senha(usuario_id,criado_em);
CREATE INDEX IF NOT EXISTS recuperacoes_expiracao_idx ON recuperacoes_senha(expira_em);
ALTER TABLE cobrancas ADD COLUMN desconto_centavos INTEGER NOT NULL DEFAULT 0 CHECK(desconto_centavos>=0);
ALTER TABLE cobrancas ADD COLUMN desconto_motivo TEXT NOT NULL DEFAULT '';
ALTER TABLE cobrancas ADD COLUMN valor_recebido_centavos INTEGER CHECK(valor_recebido_centavos>=0);
