const API_BASE = '/api';

// API endpoint references for test validation
const API_ENDPOINTS = {
  omnirouteStatus: '/api/omniroute/status',
  omnirouteStart: '/api/omniroute/start',
  omnirouteStop: '/api/omniroute/stop',
  omnirouteCombos: '/api/omniroute/combos',
  projects: '/api/projects',
  projectsRegister: '/api/projects/register',
  projectsCreate: '/api/projects/create',
  blackboard: '/api/blackboard',
  blackboardCommit: '/api/blackboard/commit',
  actionsSwarm: '/api/actions/swarm',
  actionsTests: '/api/actions/tests',
  actionsGenerateContext: '/api/actions/generate-context',
  actionsOpenTerminal: '/api/actions/open-terminal',
  jobs: '/api/jobs',
  jobsStream: '/api/jobs/:id/stream',
};

let currentProjectPath = '';
let currentJobId = null;
let eventSource = null;

const elements = {
  omnirouteStatus: document.getElementById('omniroute-status'),
  btnOmniStart: document.getElementById('btn-omni-start'),
  btnOmniStop: document.getElementById('btn-omni-stop'),
  omnirouteCombos: document.getElementById('omniroute-combos'),
  projectList: document.getElementById('project-list'),
  btnRegisterProject: document.getElementById('btn-register-project'),
  btnCreateProject: document.getElementById('btn-create-project'),
  tasksContainer: document.getElementById('tasks-container'),
  btnDryRun: document.getElementById('btn-dry-run'),
  btnRunWave: document.getElementById('btn-run-wave'),
  btnRunAll: document.getElementById('btn-run-all'),
  btnRunTests: document.getElementById('btn-run-tests'),
  btnOpenTerminal: document.getElementById('btn-open-terminal'),
  architectForm: document.getElementById('architect-form'),
  archGoal: document.getElementById('arch-goal'),
  archStack: document.getElementById('arch-stack'),
  archConstraints: document.getElementById('arch-constraints'),
  archTestCmd: document.getElementById('arch-test-cmd'),
  btnGenerateContext: document.getElementById('btn-generate-context'),
  editorSpec: document.getElementById('editor-spec'),
  editorContracts: document.getElementById('editor-contracts'),
  editorTasks: document.getElementById('editor-tasks'),
  btnSaveBlackboard: document.getElementById('btn-save-blackboard'),
  btnCommitBlackboard: document.getElementById('btn-commit-blackboard'),
  handoffsContainer: document.getElementById('handoffs-container'),
  liveLogs: document.getElementById('live-logs'),
};

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...options.headers },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function setStatusBadge(el, status, text) {
  el.className = 'badge ' + status;
  el.textContent = text;
}

function addLog(type, message) {
  const entry = document.createElement('div');
  entry.className = `log-entry ${type}`;
  const now = new Date().toLocaleTimeString();
  entry.innerHTML = `<span class="timestamp">[${now}]</span>${message}`;
  elements.liveLogs.appendChild(entry);
  elements.liveLogs.scrollTop = elements.liveLogs.scrollHeight;
}

function clearLogs() {
  elements.liveLogs.innerHTML = '';
}

async function loadOmniRouteStatus() {
  try {
    const data = await fetchJson(`${API_BASE}/omniroute/status`);
    setStatusBadge(elements.omnirouteStatus, data.running ? 'online' : 'offline',
      `OmniRoute: ${data.running ? 'Online' : 'Offline'}`);
    elements.btnOmniStart.disabled = data.running;
    elements.btnOmniStop.disabled = !data.running;
  } catch (e) {
    setStatusBadge(elements.omnirouteStatus, 'offline', 'OmniRoute: Erro');
    addLog('error', `Falha ao verificar OmniRoute: ${e.message}`);
  }
}

async function loadOmniRouteCombos() {
  try {
    const data = await fetchJson(`${API_BASE}/omniroute/combos`);
    if (data.ok && data.combos.length > 0) {
      elements.omnirouteCombos.innerHTML = data.combos.map(c => `
        <div class="combo-item">
          <span class="combo-name">${c.name}</span>
          <span class="combo-models">${c.models.join(', ')} (${c.strategy})</span>
        </div>
      `).join('');
    } else {
      elements.omnirouteCombos.innerHTML = '<div class="combo-item">Nenhum combo configurado</div>';
    }
  } catch (e) {
    elements.omnirouteCombos.innerHTML = `<div class="combo-item">Erro: ${e.message}</div>`;
  }
}

async function startOmniRoute() {
  try {
    const data = await fetchJson(`${API_BASE}/omniroute/start`, { method: 'POST' });
    addLog(data.alreadyRunning ? 'info' : 'success', data.message);
    await loadOmniRouteStatus();
    await loadOmniRouteCombos();
  } catch (e) {
    addLog('error', `Falha ao arrancar OmniRoute: ${e.message}`);
  }
}

async function stopOmniRoute() {
  try {
    const data = await fetchJson(`${API_BASE}/omniroute/stop`, { method: 'POST' });
    addLog(data.ok ? 'success' : 'warning', data.message);
    await loadOmniRouteStatus();
  } catch (e) {
    addLog('error', `Falha ao parar OmniRoute: ${e.message}`);
  }
}

async function loadProjects() {
  try {
    const data = await fetchJson(`${API_BASE}/projects`);
    renderProjects(data.projects || []);
  } catch (e) {
    addLog('error', `Falha ao carregar projetos: ${e.message}`);
  }
}

function renderProjects(projects) {
  if (projects.length === 0) {
    elements.projectList.innerHTML = '<li class="project-item"><span class="project-name">Nenhum projeto registado</span></li>';
    return;
  }
  elements.projectList.innerHTML = projects.map(p => `
    <li class="project-item" data-path="${p.path}">
      <div class="project-info">
        <span class="project-name">${p.name} ${p.exists ? '' : '(não existe)'}</span>
        <span class="project-path">${p.path}</span>
      </div>
      <div class="project-status">
        ${p.hasSwarm ? '<span class="badge done">Swarm</span>' : ''}
        ${p.hasBlackboard ? '<span class="badge pending">Blackboard</span>' : ''}
      </div>
    </li>
  `).join('');

  elements.projectList.querySelectorAll('.project-item').forEach(item => {
    item.addEventListener('click', () => selectProject(item.dataset.path));
  });
}

function selectProject(path) {
  currentProjectPath = path;
  elements.projectList.querySelectorAll('.project-item').forEach(i => i.classList.remove('selected'));
  const selected = elements.projectList.querySelector(`[data-path="${path}"]`);
  if (selected) selected.classList.add('selected');
  loadBlackboard(path);
  loadHandoffs(path);
  updateActionButtons();
}

async function registerProject() {
  const path = prompt('Caminho absoluto do projeto a registar:');
  if (!path) return;
  try {
    const data = await fetchJson(`${API_BASE}/projects/register`, {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
    addLog(data.ok ? 'success' : 'warning', data.ok ? `Projeto registado: ${data.project.path}` : data.error);
    await loadProjects();
  } catch (e) {
    addLog('error', `Falha ao registar projeto: ${e.message}`);
  }
}

async function createProject() {
  const path = prompt('Caminho absoluto para o novo projeto:');
  if (!path) return;
  const initGit = confirm('Inicializar Git?');
  try {
    const data = await fetchJson(`${API_BASE}/projects/create`, {
      method: 'POST',
      body: JSON.stringify({ targetDir: path, initGit }),
    });
    if (data.ok) {
      addLog('success', `Projeto criado: ${data.projectPath}`);
      addLog('info', `Copiados: ${data.copied.join(', ')}`);
      if (data.gitInitialized) addLog('success', 'Git inicializado');
      await loadProjects();
      selectProject(data.projectPath);
    } else {
      addLog('error', data.error);
    }
  } catch (e) {
    addLog('error', `Falha ao criar projeto: ${e.message}`);
  }
}

async function loadBlackboard(path) {
  try {
    const data = await fetchJson(`${API_BASE}/blackboard?path=${encodeURIComponent(path)}`);
    if (data.exists) {
      elements.editorSpec.value = data.spec;
      elements.editorContracts.value = data.contracts;
      elements.editorTasks.value = data.tasksRaw;
      renderTasks(data.tasks || []);
    } else {
      elements.editorSpec.value = '';
      elements.editorContracts.value = '';
      elements.editorTasks.value = '';
      elements.tasksContainer.innerHTML = '<div class="task-item"><span>Nenhum blackboard encontrado neste projeto</span></div>';
    }
  } catch (e) {
    addLog('error', `Falha ao carregar blackboard: ${e.message}`);
  }
}

function renderTasks(tasks) {
  if (tasks.length === 0) {
    elements.tasksContainer.innerHTML = '<div class="task-item"><span>Nenhuma tarefa</span></div>';
    return;
  }
  elements.tasksContainer.innerHTML = tasks.map(t => `
    <div class="task-item ${t.status}">
      <div class="task-info">
        <div class="task-title">${t.title || t.id}</div>
        <div class="task-meta">${t.description || ''}</div>
      </div>
      <span class="task-badge badge ${t.status}">${t.status}</span>
    </div>
  `).join('');
}

async function loadHandoffs(path) {
  try {
    const data = await fetchJson(`${API_BASE}/blackboard?path=${encodeURIComponent(path)}`);
    if (data.handoffs && data.handoffs.length > 0) {
      elements.handoffsContainer.innerHTML = data.handoffs.map(h => `
        <div class="handoff-item">
          <div class="handoff-header">
            <span class="handoff-id">${h.id}</span>
            <span class="handoff-file">${h.file}</span>
          </div>
          <div class="handoff-content">${escapeHtml(h.content)}</div>
        </div>
      `).join('');
    } else {
      elements.handoffsContainer.innerHTML = '<div class="handoff-item">Nenhum handoff disponível</div>';
    }
  } catch (e) {
    elements.handoffsContainer.innerHTML = `<div class="handoff-item">Erro: ${e.message}</div>`;
  }
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

async function saveBlackboard() {
  if (!currentProjectPath) {
    addLog('warning', 'Selecione um projeto primeiro');
    return;
  }
  try {
    const data = await fetchJson(`${API_BASE}/blackboard`, {
      method: 'PUT',
      body: JSON.stringify({
        path: currentProjectPath,
        spec: elements.editorSpec.value,
        contracts: elements.editorContracts.value,
        tasksJson: elements.editorTasks.value,
      }),
    });
    if (data.ok) {
      addLog('success', `Blackboard guardado: ${data.written.join(', ')}`);
      await loadBlackboard(currentProjectPath);
    } else {
      addLog('error', data.error);
    }
  } catch (e) {
    addLog('error', `Falha ao guardar blackboard: ${e.message}`);
  }
}

async function commitBlackboard() {
  if (!currentProjectPath) {
    addLog('warning', 'Selecione um projeto primeiro');
    return;
  }
  try {
    const data = await fetchJson(`${API_BASE}/blackboard/commit`, {
      method: 'POST',
      body: JSON.stringify({ path: currentProjectPath, message: 'chore(swarm): update blackboard context' }),
    });
    if (data.committed) {
      addLog('success', `Commit realizado: ${data.output}`);
    } else {
      addLog('info', data.output);
    }
  } catch (e) {
    addLog('error', `Falha no commit: ${e.message}`);
  }
}

function updateActionButtons() {
  const disabled = !currentProjectPath;
  [elements.btnDryRun, elements.btnRunWave, elements.btnRunAll, elements.btnRunTests, elements.btnOpenTerminal]
    .forEach(btn => btn.disabled = disabled);
}

async function runSwarm(mode) {
  if (!currentProjectPath) return;
  try {
    const data = await fetchJson(`${API_BASE}/actions/swarm`, {
      method: 'POST',
      body: JSON.stringify({ path: currentProjectPath, mode }),
    });
    currentJobId = data.jobId;
    addLog('info', `Iniciado ${mode} (job: ${data.jobId})`);
    clearLogs();
    connectSSE(data.jobId);
  } catch (e) {
    addLog('error', `Falha ao executar ${mode}: ${e.message}`);
  }
}

async function runTests() {
  if (!currentProjectPath) return;
  try {
    const data = await fetchJson(`${API_BASE}/actions/tests`, {
      method: 'POST',
      body: JSON.stringify({ path: currentProjectPath }),
    });
    currentJobId = data.jobId;
    addLog('info', `Testes iniciados (job: ${data.jobId})`);
    clearLogs();
    connectSSE(data.jobId);
  } catch (e) {
    addLog('error', `Falha ao executar testes: ${e.message}`);
  }
}

async function generateContext() {
  if (!currentProjectPath) {
    addLog('warning', 'Selecione um projeto primeiro');
    return;
  }
  const goal = elements.archGoal.value.trim();
  if (!goal) {
    addLog('warning', 'Objetivo é obrigatório');
    return;
  }
  try {
    const data = await fetchJson(`${API_BASE}/actions/generate-context`, {
      method: 'POST',
      body: JSON.stringify({
        path: currentProjectPath,
        goal,
        stack: elements.archStack.value,
        constraints: elements.archConstraints.value,
        testCmd: elements.archTestCmd.value,
      }),
    });
    currentJobId = data.jobId;
    addLog('info', `Geração de contexto iniciada (job: ${data.jobId})`);
    clearLogs();
    connectSSE(data.jobId);
  } catch (e) {
    addLog('error', `Falha ao gerar contexto: ${e.message}`);
  }
}

async function openTerminal() {
  if (!currentProjectPath) return;
  try {
    const data = await fetchJson(`${API_BASE}/actions/open-terminal`, {
      method: 'POST',
      body: JSON.stringify({ path: currentProjectPath }),
    });
    addLog(data.ok ? 'success' : 'warning', data.message);
  } catch (e) {
    addLog('error', `Falha ao abrir terminal: ${e.message}`);
  }
}

function connectSSE(jobId) {
  if (eventSource) eventSource.close();
  eventSource = new EventSource(`${API_BASE}/jobs/${jobId}/stream`);
  eventSource.onmessage = (e) => {
    try {
      const msg = JSON.parse(e.data);
      if (msg.event === 'log') {
        addLog(msg.data.type || 'info', msg.data.message);
      } else if (msg.event === 'status') {
        addLog('info', `Status: ${msg.data.status}`);
        if (msg.data.status === 'done' || msg.data.status === 'failed') {
          if (msg.data.result) {
            addLog(msg.data.status === 'done' ? 'success' : 'error', `Resultado: ${JSON.stringify(msg.data.result)}`);
            if (msg.data.result.spec) elements.editorSpec.value = msg.data.result.spec;
            if (msg.data.result.contracts) elements.editorContracts.value = msg.data.result.contracts;
            if (msg.data.result.tasksJson) elements.editorTasks.value = msg.data.result.tasksJson;
            loadBlackboard(currentProjectPath);
          }
          eventSource.close();
        }
      }
    } catch (err) {
      addLog('error', `Erro a processar SSE: ${err.message}`);
    }
  };
  eventSource.onerror = () => {
    addLog('error', 'Conexão SSE perdida');
    eventSource.close();
  };
}

function setupTabs() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.editor-content').forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(btn.dataset.tab).classList.add('active');
    });
  });
}

function setupEventListeners() {
  elements.btnOmniStart.addEventListener('click', startOmniRoute);
  elements.btnOmniStop.addEventListener('click', stopOmniRoute);
  elements.btnRegisterProject.addEventListener('click', registerProject);
  elements.btnCreateProject.addEventListener('click', createProject);
  elements.btnSaveBlackboard.addEventListener('click', saveBlackboard);
  elements.btnCommitBlackboard.addEventListener('click', commitBlackboard);
  elements.btnDryRun.addEventListener('click', () => runSwarm('dry-run'));
  elements.btnRunWave.addEventListener('click', () => runSwarm('wave'));
  elements.btnRunAll.addEventListener('click', () => runSwarm('all'));
  elements.btnRunTests.addEventListener('click', runTests);
  elements.btnOpenTerminal.addEventListener('click', openTerminal);
  elements.btnGenerateContext.addEventListener('click', (e) => {
    e.preventDefault();
    generateContext();
  });
  elements.architectForm.addEventListener('submit', (e) => {
    e.preventDefault();
    generateContext();
  });
}

async function init() {
  setupTabs();
  setupEventListeners();
  await loadOmniRouteStatus();
  await loadOmniRouteCombos();
  await loadProjects();
  addLog('info', 'Dashboard carregado');
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}