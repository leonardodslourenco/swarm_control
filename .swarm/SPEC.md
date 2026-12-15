# SPEC — Swarm Control Dashboard (Localhost)

## 1. Objetivo
Construir uma **Dashboard web local e ultra-leve** (Node.js nativo + HTML/CSS/JS puro, **0 dependências npm**) para controlar todo o fluxo do *Swarm* (OmniRoute + Projetos + Gerador de Contexto Arquiteto + Execução de Vagas e Handoffs) sem ter de correr comandos manualmente no terminal.

## 2. Requisitos Funcionais
1. **Controlo do Gateway OmniRoute (`127.0.0.1:20128`):**
   - Verificar se o OmniRoute está ativo (`running: true/false`).
   - Arrancar e parar o OmniRoute usando os scripts locais em `~/tools/start-omniroute.ps1` e `~/tools/stop-omniroute.ps1`.
   - Consultar os combos configurados (`swarm-exec`, `swarm-critic`) via API local do OmniRoute sem nunca expor o token interno ao browser.
2. **Gestor de Projetos (Abrir ou Criar Novo):**
   - Registar/listar pastas de projetos locais num registo privado fora do Git (`~/.config/omniroute/projects.json`).
   - Criar um novo projeto de raiz e copiar automaticamente o template do Swarm (`CLAUDE.md`, `.claude/agents/`, `.claude/skills/`, `.claude/settings.json`, `scripts/hooks/`, `scripts/swarm-run.mjs`, `.gitignore`, `.claudeignore`, `.swarm/handoffs/`), inicializando `git init`.
   - Ler, editar e fazer commit dos ficheiros do Blackboard (`.swarm/SPEC.md`, `.swarm/CONTRACTS.md`, `.swarm/TASKS.json`) e visualizar `.swarm/handoffs/*.md`.
3. **Gerador de Contexto (Nível 0 — Arquiteto):**
   - Construir o prompt de Arquiteto (Topologia em Diamante, vagas disjuntas de max 3 tarefas, contratos congelados, `verify_cmd` determinístico) a partir do objetivo/stack/restrições do utilizador.
   - Executar o gerador via `claude` ligado ao OmniRoute isolado, extrair os 3 blocos (`SPEC.md`, `CONTRACTS.md`, `TASKS.json`) e devolvê-los prontos a rever/guardar/commitar na UI.
4. **Controlo de Execução do Swarm:**
   - Executar `node scripts/swarm-run.mjs --dry-run`, `--wave`, `--all`, `npm test`, e abrir um terminal PowerShell com `claude-swarm` na pasta do projeto.
   - Transmitir logs em tempo real para o browser via Server-Sent Events (SSE).
5. **Interface Web (UI):**
   - Painel limpo em português, tema escuro, responsivo, 100% offline (sem CDNs externos), com secções para OmniRoute, Projetos, Tarefas/Execução+Logs, Gerador de Contexto e Handoffs.

## 3. Requisitos Não-Funcionais e Segurança (Inegociáveis)
- **Apenas `127.0.0.1`:** O servidor HTTP DEVE escutar exclusivamente em `127.0.0.1` (porta padrão `4173`). Deve lançar erro se for tentado bind em `0.0.0.0` ou endereço não-loopback.
- **Zero segredos expostos:** O token de `~/.config/omniroute/token` nunca pode ser enviado em respostas HTTP, logs ou HTML/JS.
- **Zero dependências externas:** Apenas módulos built-in de Node.js (`node:http`, `node:net`, `node:fs`, `node:path`, `node:os`, `node:child_process`, `node:crypto`).
- **Sem path traversal:** O servidor de ficheiros estáticos deve restringir rigorosamente as leituras a `dashboard/public/`.

## 4. Critérios de Aceitação
- Todos os testes unitários em `tests/dashboard/*.test.mjs` e `tests/*.test.mjs` passam com `npm test`.
- `node dashboard/server.mjs` arranca em `http://127.0.0.1:4173` e responde corretamente a `GET /` e `GET /api/omniroute/status`.
