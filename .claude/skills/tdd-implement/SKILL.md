---
name: tdd-implement
description: Implementar código com disciplina TDD estrita a partir de contratos (.swarm/CONTRACTS.md), handoffs de dependências e verificação determinística (verify_cmd).
---

# Competência: Implementação TDD Determinística

Usa esta competência ao implementar um módulo ou tarefa (tanto em modo rápido como em *worktree* do *swarm*).

## Fluxo Obrigatório

1. **Carregar Contexto Mínimo Certo:**
   - Lê `.swarm/CONTRACTS.md` na secção da tarefa, os handoffs das dependências (`depends_on`) e os testes alvo.
2. **Confirmar Red (se testes existirem):**
   - Corre `verify_cmd` uma vez para ver exatamente o que falta ou falha.
3. **Implementar Apenas o Necessário:**
   - Escreve código limpo, modular e estritamente dentro de `allowed_files`.
   - Trata todos os casos-limite definidos no contrato (inputs inválidos, vazios, tipos errados, empates).
   - Nunca introduzas dependências externas sem estarem previstas no contrato.
4. **Confirmar Green (Portão 1):**
   - Executa `verify_cmd` e confirma saída 100% verde (`0` falhas).
5. **Registar Handoff Útil para Tarefas Futuras:**
   - Se a tarefa pertencer ao *swarm*, escreve `.swarm/handoffs/<TASK_ID>.md` de forma curta (< 30 linhas) indicando: o que foi implementado, decisões técnicas relevantes para tarefas dependentes e a saída exata de `verify_cmd`.
