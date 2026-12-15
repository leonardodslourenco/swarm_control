---
name: code-review-gate
description: Auditoria técnica só leitura de diffs contra contratos, escopo (Blast Radius), casos-limite, segurança e evidência de testes.
---

# Competência: Revisão Cruzada (Portão 2 — Só Leitura)

Usa esta competência ao auditar alterações de uma branch ou tarefa antes do merge.

## Checklist de Auditoria

1. **Escopo (Blast Radius):**
   - Verifica `git diff --name-only <base>...<branch>`. Qualquer ficheiro fora de `allowed_files` (exceto `.swarm/handoffs/<TASK_ID>.md`) é violação imediata.
2. **Conformidade de Contrato:**
   - Compara assinaturas, nomes exportados, tipos, formatos de retorno e erros lançados contra `.swarm/CONTRACTS.md`.
3. **Segurança e Higiene:**
   - Zero segredos, chaves API, tokens, `.env`, comandos perigosos ou código morto/*placeholders* (`TODO`, `throw new Error("Not implemented")`).
4. **Casos-Limite e Testes:**
   - Confirma que a implementação trata os casos-limite especificados em `.swarm/SPEC.md` e que o handoff apresenta evidência real de `verify_cmd` a passar.
5. **Veredicto Objetivo:**
   - Devolve `VEREDICTO: APROVADO` ou `VEREDICTO: REJEITADO` com lista numerada (ficheiro + motivo + correção exigida).
