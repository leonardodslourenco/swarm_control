---
name: swarm-architect
description: Decompor um projeto ou funcionalidade completa no trio Blackboard (.swarm/SPEC.md, .swarm/CONTRACTS.md, .swarm/TASKS.json) com DAG válido, allowed_files disjuntos e verify_cmd determinístico.
---

# Competência: Arquiteto de Swarm (Nível 0 — Blackboard)

Usa esta competência quando precisares de planear um projeto completo ou uma nova funcionalidade para execução pelo *swarm*.

## Checklist Obrigatória

1. **`.swarm/SPEC.md` (Visão e Critérios):**
   - Define o objetivo, stack/runtime, requisitos funcionais, não-funcionais e o comando global de testes.
2. **`.swarm/CONTRACTS.md` (Contratos Congelados):**
   - Especifica assinaturas exatas (nomes de ficheiros, símbolos exportados, parâmetros, tipos de retorno, exceções e invariantes).
   - Deve ser suficientemente preciso para que dois módulos construídos em paralelo encaixem sem comunicação direta entre executores.
3. **`.swarm/TASKS.json` (DAG + Topologia em Diamante):**
   - Cada tarefa tem obrigatoriamente: `id`, `title`, `description`, `status` (`"pending"`), `depends_on`, `allowed_files`, `verify_cmd`, `attempts` (`0`).
   - **Disjunção por vaga:** tarefas sem relação de dependência que possam correr juntas **nunca** podem partilhar ficheiros em `allowed_files`.
   - **Granularidade certa:** cada tarefa deve ter 1 a 3 ficheiros em `allowed_files` e ser concluível em <= 15 turnos.
   - **Integração em vaga própria:** módulos que ligam vários componentes entram numa tarefa posterior com `depends_on` explícito (ex.: `["T-01", "T-02"]`).
4. **Testes Congelados Antes da Vaga 1:**
   - Sempre que possível, cria os ficheiros de teste e stubs mínimos antes da primeira vaga para que `verify_cmd` valide o contrato real sem deixar o executor enfraquecer testes.
5. **Validação Final:**
   - Corre `node scripts/swarm-run.mjs --dry-run` para confirmar que o DAG não tem ciclos, dependências inexistentes nem sobreposições.
