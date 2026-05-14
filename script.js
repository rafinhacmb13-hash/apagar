'use strict';

const STORAGE_KEY = 'controleFinanceiroPWA.v3';
const DEFAULT_API_URL = 'https://script.google.com/macros/s/AKfycbzb1XlFawL49EtVr0tUVzp2LFmUWAb9kzCcycNHs2ZdPLcEwHjH1GUmnVkQcmypZ40VkQ/exec';
const LEGACY_STORAGE_KEYS = ['controleFinanceiroPWA.v2', 'controleFinanceiroPWA.v1'];

const defaultState = () => ({
  config: { apiUrl: DEFAULT_API_URL },
  cartoes: [],
  faturas: [],
  contas: [],
  gastos: [],
  receitas: [],
  dividas: [],
  comprovantes: []
});

const ENTITIES = ['cartoes', 'faturas', 'contas', 'gastos', 'receitas', 'dividas', 'comprovantes'];
const ENTITY_TO_TAB = {
  cartoes: 'cartoes',
  faturas: 'faturas',
  contas: 'contas',
  gastos: 'gastos',
  receitas: 'receitas',
  dividas: 'dividas',
  comprovantes: 'comprovantes'
};

let state = loadLocal();
if (!state.config.apiUrl || /COLE_AQUI|SEU_CODIGO|SUA_URL/i.test(String(state.config.apiUrl))) {
  state.config.apiUrl = DEFAULT_API_URL;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (_) {}
}
let cameraStream = null;
let selectedReceiptFile = null;
let installPrompt = null;
let syncQueue = Promise.resolve();
let saveVersion = 0;

const qs = (selector, root = document) => root.querySelector(selector);
const qsa = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const brl = value => Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const today = () => new Date().toISOString().slice(0, 10);
const currentMonth = (date = new Date()) => {
  const d = typeof date === 'string' ? new Date(`${date.slice(0, 10)}T12:00:00`) : date;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const uid = () => `id_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
const numberValue = value => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  let text = String(value ?? '0').replace(/[^\d,.-]/g, '').trim();
  if (!text) return 0;

  const lastComma = text.lastIndexOf(',');
  const lastDot = text.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    text = lastComma > lastDot ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '');
  } else if (lastComma >= 0) {
    text = text.replace(',', '.');
  } else if ((text.match(/\./g) || []).length > 1) {
    text = text.replace(/\./g, '');
  }

  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : 0;
};
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
}[char]));

function readStorage(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { return null; }
}

function normalizeState(raw) {
  const base = defaultState();
  const safe = raw && typeof raw === 'object' ? raw : {};
  const result = { ...base, ...safe, config: { ...base.config, ...(safe.config || {}) } };
  if (!result.config.apiUrl || /COLE_AQUI|SEU_CODIGO|SUA_URL/i.test(String(result.config.apiUrl))) result.config.apiUrl = DEFAULT_API_URL;
  ENTITIES.forEach(entity => { result[entity] = Array.isArray(safe[entity]) ? safe[entity] : []; });
  return result;
}

function loadLocal() {
  const current = readStorage(STORAGE_KEY);
  if (current) return normalizeState(current);
  for (const legacyKey of LEGACY_STORAGE_KEYS) {
    const legacy = readStorage(legacyKey);
    if (legacy) {
      const migrated = normalizeState(legacy);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
      return migrated;
    }
  }
  return defaultState();
}

function saveLocal() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function toast(message, type = '') {
  const host = qs('#toast');
  if (!host) return;
  const box = document.createElement('div');
  box.className = `toast-msg ${type}`;
  box.textContent = message;
  host.appendChild(box);
  setTimeout(() => box.remove(), 4200);
}

function setSyncStatus(text, type = '') {
  const el = qs('#syncStatus');
  if (!el) return;
  el.textContent = text;
  el.className = `sync-pill ${type}`;
}

async function api(action, payload = {}) {
  const url = String(state.config.apiUrl || '').trim();
  if (!url) throw new Error('URL do Apps Script não configurada.');

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action, payload })
  });

  const text = await response.text();
  let data;
  try { data = JSON.parse(text); }
  catch (_) { throw new Error('Resposta inválida do Apps Script. Confira a implantação /exec.'); }

  if (!response.ok || !data.ok) throw new Error(data.error || `Erro HTTP ${response.status}`);
  return data.data;
}

function queueSync(message = 'Salvo') {
  saveLocal();
  renderAll();

  if (!String(state.config.apiUrl || '').trim()) {
    setSyncStatus('Modo local', '');
    toast(`${message} no navegador. Configure a URL para sincronizar com Google Sheets.`, 'warn');
    return Promise.resolve(false);
  }

  const version = ++saveVersion;
  const snapshot = JSON.parse(JSON.stringify(state));
  syncQueue = syncQueue
    .catch(() => null)
    .then(async () => {
      setSyncStatus('Sincronizando...', '');
      try {
        await api('saveAll', snapshot);
        if (version === saveVersion) setSyncStatus('Sincronizado', 'ok');
        toast(`${message} e sincronizado com Google Sheets.`, 'ok');
        return true;
      } catch (error) {
        setSyncStatus('Falha na sincronização', 'err');
        toast(`Salvo localmente, mas não sincronizou: ${error.message}`, 'err');
        return false;
      }
    });
  return syncQueue;
}

async function loadFromServer() {
  if (!state.config.apiUrl) {
    renderAll();
    setSyncStatus('Modo local', '');
    return;
  }

  try {
    setSyncStatus('Carregando do Sheets...', '');
    const remote = await api('loadAll', {});
    const apiUrl = state.config.apiUrl;
    state = normalizeState({ ...remote, config: { ...(remote.config || {}), apiUrl } });
    saveLocal();
    renderAll();
    setSyncStatus('Sincronizado', 'ok');
    toast('Dados carregados do Google Sheets.', 'ok');
  } catch (error) {
    setSyncStatus('Falha ao carregar', 'err');
    toast(error.message, 'err');
    renderAll();
  }
}

function formData(form) {
  const data = Object.fromEntries(new FormData(form).entries());
  ['valor', 'limite', 'fechamento', 'vencimento', 'valorTotal', 'valorPago', 'pagamentoMensal'].forEach(key => {
    if (key in data) data[key] = numberValue(data[key]);
  });
  return data;
}

function fillForm(form, data) {
  Object.entries(data).forEach(([key, value]) => {
    if (form.elements[key]) form.elements[key].value = value ?? '';
  });
  form.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function upsert(entity, data) {
  if (!ENTITIES.includes(entity)) throw new Error(`Entidade inválida: ${entity}`);
  const now = new Date().toISOString();
  const clean = { ...data, updatedAt: now };

  if (clean.id) {
    const index = state[entity].findIndex(item => item.id === clean.id);
    if (index >= 0) {
      state[entity][index] = { ...state[entity][index], ...clean };
      return state[entity][index];
    }
  }

  const created = { ...clean, id: uid(), createdAt: now };
  state[entity].push(created);
  return created;
}

function removeItem(entity, id) {
  if (!ENTITIES.includes(entity)) return;
  state[entity] = state[entity].filter(item => item.id !== id);
}

function findCard(id) { return state.cartoes.find(card => card.id === id); }
function cardName(id) {
  const card = findCard(id);
  return card ? `${card.nome || 'Cartão'}${card.banco ? ` - ${card.banco}` : ''}` : 'Cartão removido';
}

function monthLabel(month) {
  if (!month || !/^\d{4}-\d{2}$/.test(month)) return '-';
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(year, monthNumber - 1, 1).toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' });
}

function sameMonth(date, month) { return Boolean(date && String(date).slice(0, 7) === month); }
function recurringFrom(date, month) { return Boolean(date && String(date).slice(0, 7) <= month); }
function activeStatus(status) { return !['cancelada', 'cancelado', 'quitada'].includes(String(status || '').toLowerCase()); }

function statusTag(status) {
  const value = String(status || '-').toLowerCase();
  const className = value.includes('paga') || value.includes('quitada') ? 'ok' : value.includes('cancel') ? 'bad' : 'warn';
  return `<span class="tag ${className}">${escapeHtml(status || '-')}</span>`;
}

function monthTotals(month, debtMap = null) {
  const receitas = state.receitas
    .filter(item => item.tipo === 'recorrente' ? recurringFrom(item.data, month) : sameMonth(item.data, month))
    .reduce((sum, item) => sum + numberValue(item.valor), 0);

  const faturas = state.faturas
    .filter(item => item.mes === month && String(item.status).toLowerCase() !== 'cancelada')
    .reduce((sum, item) => sum + numberValue(item.valor), 0);

  const contas = state.contas
    .filter(item => String(item.status).toLowerCase() !== 'cancelada')
    .filter(item => item.tipo === 'fixa' ? recurringFrom(item.data, month) : sameMonth(item.data, month))
    .reduce((sum, item) => sum + numberValue(item.valor), 0);

  const gastos = state.gastos
    .filter(item => sameMonth(item.data, month))
    .reduce((sum, item) => sum + numberValue(item.valor), 0);

  let dividas = 0;
  state.dividas.filter(item => String(item.status).toLowerCase() !== 'quitada').forEach(item => {
    const remainingBase = Math.max(numberValue(item.valorTotal) - numberValue(item.valorPago), 0);
    const key = item.id || item.nome || uid();
    const remaining = debtMap ? (debtMap[key] ?? remainingBase) : remainingBase;
    const monthly = numberValue(item.pagamentoMensal);
    const payment = monthly > 0 ? Math.min(remaining, monthly) : 0;
    dividas += payment;
    if (debtMap) debtMap[key] = Math.max(remaining - payment, 0);
  });

  const saidas = faturas + contas + gastos + dividas;
  return { receitas, faturas, contas, gastos, dividas, saidas, saldo: receitas - saidas };
}

function nextMonths(count = 12) {
  const base = new Date();
  base.setDate(1);
  return Array.from({ length: count }, (_, index) => {
    const d = new Date(base.getFullYear(), base.getMonth() + index, 1);
    return currentMonth(d);
  });
}

function projectionRows(count = 12) {
  const debtMap = {};
  state.dividas.filter(item => String(item.status).toLowerCase() !== 'quitada').forEach(item => {
    debtMap[item.id || item.nome || uid()] = Math.max(numberValue(item.valorTotal) - numberValue(item.valorPago), 0);
  });

  let accumulated = 0;
  return nextMonths(count).map(month => {
    const totals = monthTotals(month, debtMap);
    accumulated += totals.saldo;
    return { month, ...totals, acumulado: accumulated };
  });
}

function renderDashboard() {
  const month = currentMonth();
  const totals = monthTotals(month);
  const openDebt = state.dividas
    .filter(item => String(item.status).toLowerCase() !== 'quitada')
    .reduce((sum, item) => sum + Math.max(numberValue(item.valorTotal) - numberValue(item.valorPago), 0), 0);
  const rows = projectionRows(12);
  const best = rows.reduce((winner, item) => item.saldo > winner.saldo ? item : winner, rows[0] || { month, saldo: 0 });

  const cards = [
    ['Faturas do mês', totals.faturas],
    ['Contas básicas', totals.contas],
    ['Gastos avulsos', totals.gastos],
    ['Dívidas abertas', openDebt],
    ['Saída prevista', totals.saidas],
    ['Sobra prevista', totals.saldo],
    ['Entradas previstas', totals.receitas],
    ['Melhor mês', `${monthLabel(best.month)} • ${brl(best.saldo)}`]
  ];

  qs('#dashboardCards').innerHTML = cards.map(([label, value]) => `
    <article class="card metric ${typeof value === 'number' && value >= 0 ? 'positive' : 'negative'}">
      <span>${escapeHtml(label)}</span>
      <strong>${typeof value === 'number' ? brl(value) : escapeHtml(value)}</strong>
    </article>`).join('');

  const monthInvoices = state.faturas.filter(item => item.mes === month && String(item.status).toLowerCase() !== 'cancelada');
  qs('#dashboardFaturas').innerHTML = monthInvoices.length
    ? monthInvoices.map(item => `<div class="mini-item"><b>${escapeHtml(cardName(item.cartaoId))}</b><span>${brl(item.valor)}</span></div>`).join('')
    : '<div class="empty">Nenhuma fatura lançada neste mês.</div>';

  let monthToPay = '-';
  let extraAvailable = 0;
  for (const item of rows) {
    if (item.saldo > 0) extraAvailable += item.saldo;
    if (openDebt > 0 && extraAvailable >= openDebt) {
      monthToPay = monthLabel(item.month);
      break;
    }
  }

  qs('#debtSuggestion').innerHTML = openDebt > 0
    ? `Com as sobras positivas previstas, a quitação das dívidas pode acontecer por volta de <b>${escapeHtml(monthToPay)}</b>. Dívida aberta: <b>${brl(openDebt)}</b>.`
    : 'Você não tem dívida aberta cadastrada.';
}

function renderSelects() {
  const options = state.cartoes.map(card => `<option value="${escapeHtml(card.id)}">${escapeHtml(card.nome || 'Cartão')}${card.banco ? ` - ${escapeHtml(card.banco)}` : ''}</option>`).join('');
  qsa('select[name="cartaoId"]').forEach(select => {
    select.innerHTML = options || '<option value="">Cadastre um cartão primeiro</option>';
  });
}

function renderTable(targetSelector, rows, columns, entity, options = {}) {
  const target = qs(targetSelector);
  if (!target) return;

  if (!rows.length) {
    target.innerHTML = '<div class="empty">Nenhum registro encontrado.</div>';
    return;
  }

  const header = columns.map(column => `<th>${escapeHtml(column.label)}</th>`).join('') + '<th>Ações</th>';
  const body = rows.map(row => {
    const cells = columns.map(column => {
      const value = column.render ? column.render(row) : escapeHtml(row[column.key]);
      return `<td data-label="${escapeHtml(column.label)}">${value || '-'}</td>`;
    }).join('');
    const editButton = options.edit === false ? '' : `<button class="btn ghost" data-edit="${entity}" data-id="${escapeHtml(row.id)}">Editar</button>`;
    const statusButton = options.status ? `<button class="btn soft" data-status="${entity}" data-id="${escapeHtml(row.id)}">Status</button>` : '';
    return `<tr>${cells}<td data-label="Ações"><div class="actions">${editButton}${statusButton}<button class="btn danger" data-delete="${entity}" data-id="${escapeHtml(row.id)}">Excluir</button></div></td></tr>`;
  }).join('');

  target.innerHTML = `<div class="table-wrap"><table class="data-table"><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function renderTables() {
  renderTable('#cartoesTable', state.cartoes, [
    { label: 'Cartão', render: row => escapeHtml(row.nome) },
    { label: 'Banco', key: 'banco' },
    { label: 'Venc.', key: 'vencimento' },
    { label: 'Limite', render: row => brl(row.limite) }
  ], 'cartoes');

  renderTable('#faturasTable', [...state.faturas].sort((a, b) => String(b.mes || '').localeCompare(String(a.mes || ''))), [
    { label: 'Mês', render: row => monthLabel(row.mes) },
    { label: 'Cartão', render: row => escapeHtml(cardName(row.cartaoId)) },
    { label: 'Valor', render: row => brl(row.valor) },
    { label: 'Status', render: row => statusTag(row.status) }
  ], 'faturas', { status: true });

  renderTable('#contasTable', state.contas, [
    { label: 'Descrição', key: 'descricao' },
    { label: 'Venc.', key: 'data' },
    { label: 'Valor', render: row => brl(row.valor) },
    { label: 'Tipo', key: 'tipo' },
    { label: 'Status', render: row => statusTag(row.status) }
  ], 'contas', { status: true });

  renderTable('#gastosTable', state.gastos, [
    { label: 'Data', key: 'data' },
    { label: 'Descrição', key: 'descricao' },
    { label: 'Valor', render: row => brl(row.valor) },
    { label: 'Categoria', key: 'categoria' },
    { label: 'Forma', key: 'formaPagamento' }
  ], 'gastos');

  renderTable('#receitasTable', state.receitas, [
    { label: 'Data', key: 'data' },
    { label: 'Descrição', key: 'descricao' },
    { label: 'Valor', render: row => brl(row.valor) },
    { label: 'Tipo', key: 'tipo' }
  ], 'receitas');

  renderTable('#dividasTable', state.dividas, [
    { label: 'Dívida', key: 'nome' },
    { label: 'Restante', render: row => brl(Math.max(numberValue(row.valorTotal) - numberValue(row.valorPago), 0)) },
    { label: 'Pag. mensal', render: row => brl(row.pagamentoMensal) },
    { label: 'Status', render: row => statusTag(row.status) }
  ], 'dividas', { status: true });

  renderTable('#comprovantesTable', state.comprovantes, [
    { label: 'Data', key: 'data' },
    { label: 'Tipo', key: 'tipoLancamento' },
    { label: 'Origem', key: 'estabelecimento' },
    { label: 'Valor', render: row => brl(row.valor) },
    { label: 'Categoria', key: 'categoria' }
  ], 'comprovantes', { edit: false });
}

function renderProjection() {
  const rows = projectionRows(12);
  qs('#projectionTable').innerHTML = `<div class="table-wrap"><table class="data-table"><thead><tr><th>Mês</th><th>Entradas</th><th>Faturas</th><th>Contas</th><th>Gastos</th><th>Dívidas</th><th>Saídas</th><th>Saldo</th><th>Acumulado</th></tr></thead><tbody>${rows.map(row => `<tr class="${row.saldo >= 0 ? 'positive-row' : 'negative-row'}"><td data-label="Mês"><b>${monthLabel(row.month)}</b></td><td data-label="Entradas">${brl(row.receitas)}</td><td data-label="Faturas">${brl(row.faturas)}</td><td data-label="Contas">${brl(row.contas)}</td><td data-label="Gastos">${brl(row.gastos)}</td><td data-label="Dívidas">${brl(row.dividas)}</td><td data-label="Saídas">${brl(row.saidas)}</td><td data-label="Saldo"><b>${brl(row.saldo)}</b></td><td data-label="Acumulado"><b>${brl(row.acumulado)}</b></td></tr>`).join('')}</tbody></table></div>`;
}

function listBlock(items, renderer) {
  return items.length ? `<div class="mini-list">${items.map(renderer).join('')}</div>` : '<div class="empty">Sem registros.</div>';
}

function renderMonthly() {
  const input = qs('#monthFilter');
  const month = input?.value || currentMonth();
  if (input) input.value = month;
  const totals = monthTotals(month);

  qs('#monthlySummary').innerHTML = [
    ['Entradas', totals.receitas],
    ['Saídas', totals.saidas],
    ['Resultado', totals.saldo],
    ['Mês', monthLabel(month)]
  ].map(([label, value]) => `<article class="card metric ${typeof value === 'number' && value >= 0 ? 'positive' : 'negative'}"><span>${escapeHtml(label)}</span><strong>${typeof value === 'number' ? brl(value) : escapeHtml(value)}</strong></article>`).join('');

  qs('#monthFaturas').innerHTML = listBlock(
    state.faturas.filter(item => item.mes === month && String(item.status).toLowerCase() !== 'cancelada'),
    item => `<div class="mini-item"><b>${escapeHtml(cardName(item.cartaoId))}</b><span>${brl(item.valor)}</span></div>`
  );
  qs('#monthContas').innerHTML = listBlock(
    state.contas.filter(item => String(item.status).toLowerCase() !== 'cancelada').filter(item => item.tipo === 'fixa' ? recurringFrom(item.data, month) : sameMonth(item.data, month)),
    item => `<div class="mini-item"><b>${escapeHtml(item.descricao)}</b><span>${brl(item.valor)}</span></div>`
  );
  qs('#monthGastos').innerHTML = listBlock(
    state.gastos.filter(item => sameMonth(item.data, month)),
    item => `<div class="mini-item"><b>${escapeHtml(item.descricao)}</b><span>${brl(item.valor)}</span></div>`
  );
  qs('#monthReceitas').innerHTML = listBlock(
    state.receitas.filter(item => item.tipo === 'recorrente' ? recurringFrom(item.data, month) : sameMonth(item.data, month)),
    item => `<div class="mini-item"><b>${escapeHtml(item.descricao)}</b><span>${brl(item.valor)}</span></div>`
  );
}

function renderConfig() {
  const form = qs('#configForm');
  if (form?.elements.apiUrl) form.elements.apiUrl.value = state.config.apiUrl || '';
}

function renderAll() {
  renderSelects();
  renderDashboard();
  renderTables();
  renderProjection();
  renderMonthly();
  renderConfig();
}

function bindForms() {
  const forms = [
    ['cartaoForm', 'cartoes', 'Cartão salvo'],
    ['faturaForm', 'faturas', 'Fatura salva'],
    ['contaForm', 'contas', 'Conta salva'],
    ['gastoForm', 'gastos', 'Gasto salvo'],
    ['receitaForm', 'receitas', 'Entrada salva'],
    ['dividaForm', 'dividas', 'Dívida salva']
  ];

  forms.forEach(([id, entity, message]) => {
    const form = qs(`#${id}`);
    if (!form) return;
    form.addEventListener('submit', event => {
      event.preventDefault();
      try {
        upsert(entity, formData(form));
        form.reset();
        queueSync(message);
      } catch (error) {
        toast(error.message, 'err');
      }
    });
  });

  const configForm = qs('#configForm');
  configForm?.addEventListener('submit', event => {
    event.preventDefault();
    state.config.apiUrl = event.target.elements.apiUrl.value.trim();
    saveLocal();
    renderAll();
    toast('Backend automático salvo.', 'ok');
    if (state.config.apiUrl) queueSync('Configuração salva');
  });

  qs('#receiptForm')?.addEventListener('submit', event => {
    event.preventDefault();
    const data = formData(event.target);
    const base = {
      data: data.data || today(),
      valor: numberValue(data.valor),
      categoria: data.categoria || 'Comprovante',
      observacao: data.observacao || data.texto || '',
      formaPagamento: data.formaPagamento || '',
      origemComprovante: 'OCR'
    };

    if (!base.valor) {
      toast('Informe o valor antes de lançar.', 'warn');
      return;
    }

    if (data.tipoLancamento === 'receita') {
      upsert('receitas', { ...base, descricao: data.estabelecimento || 'Entrada via comprovante', tipo: 'avulsa' });
    } else {
      upsert('gastos', { ...base, descricao: data.estabelecimento || 'Gasto via comprovante' });
    }

    upsert('comprovantes', { ...data, data: base.data, valor: base.valor });
    event.target.reset();
    selectedReceiptFile = null;
    const preview = qs('#receiptPreview');
    if (preview) preview.innerHTML = '';
    queueSync('Comprovante lançado');
  });
}

function bindGlobalActions() {
  qsa('.tab').forEach(button => button.addEventListener('click', () => openTab(button.dataset.tab)));
  qsa('[data-open-tab]').forEach(button => button.addEventListener('click', () => openTab(button.dataset.openTab)));
  qs('#refreshBtn')?.addEventListener('click', loadFromServer);
  qs('#syncNowBtn')?.addEventListener('click', () => queueSync('Sincronização manual'));
  qs('#monthFilter')?.addEventListener('change', renderMonthly);

  qs('#testApiBtn')?.addEventListener('click', async () => {
    try {
      await api('ping', {});
      toast('Conexão com Apps Script OK.', 'ok');
      setSyncStatus('Conectado', 'ok');
    } catch (error) {
      toast(error.message, 'err');
      setSyncStatus('Erro na conexão', 'err');
    }
  });

  document.addEventListener('click', event => {
    const editButton = event.target.closest('[data-edit]');
    const deleteButton = event.target.closest('[data-delete]');
    const statusButton = event.target.closest('[data-status]');

    if (editButton) {
      const entity = editButton.dataset.edit;
      const item = state[entity]?.find(row => row.id === editButton.dataset.id);
      const form = document.querySelector(`[data-entity="${entity}"]`);
      if (item && form) {
        openTab(ENTITY_TO_TAB[entity] || 'dashboard');
        fillForm(form, item);
      }
      return;
    }

    if (deleteButton) {
      const entity = deleteButton.dataset.delete;
      if (confirm('Deseja excluir este registro?')) {
        removeItem(entity, deleteButton.dataset.id);
        queueSync('Registro excluído');
      }
      return;
    }

    if (statusButton) {
      const entity = statusButton.dataset.status;
      const item = state[entity]?.find(row => row.id === statusButton.dataset.id);
      if (item) {
        item.status = nextStatus(item.status, entity);
        item.updatedAt = new Date().toISOString();
        queueSync('Status atualizado');
      }
    }
  });
}

function nextStatus(current, entity) {
  const value = String(current || '').toLowerCase();
  if (entity === 'dividas') return value === 'quitada' ? 'aberta' : 'quitada';
  if (value === 'paga') return 'pendente';
  if (value === 'cancelada') return 'pendente';
  return 'paga';
}

function openTab(id) {
  qsa('.tab').forEach(tab => tab.classList.toggle('active', tab.dataset.tab === id));
  qsa('.panel').forEach(panel => panel.classList.toggle('active', panel.id === id));
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function parseReceiptText(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const cnpj = clean.match(/\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/)?.[0] || '';
  const dateRaw = clean.match(/\b(\d{2})[\/.\-](\d{2})[\/.\-](\d{2,4})\b/);
  let data = today();
  if (dateRaw) {
    const year = dateRaw[3].length === 2 ? `20${dateRaw[3]}` : dateRaw[3];
    data = `${year}-${dateRaw[2]}-${dateRaw[1]}`;
  }

  const moneyMatches = [...clean.matchAll(/(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*|\d{1,6})[,\.]\d{2}/g)]
    .map(match => numberValue(match[0].replace('R$', '').trim()));
  const valor = moneyMatches.length ? Math.max(...moneyMatches) : 0;
  const lower = clean.toLowerCase();
  const formaPagamento = lower.includes('pix') ? 'Pix'
    : lower.includes('credito') || lower.includes('crédito') ? 'Cartão de crédito'
    : lower.includes('debito') || lower.includes('débito') ? 'Cartão de débito'
    : lower.includes('dinheiro') ? 'Dinheiro'
    : '';
  const firstLine = String(text || '').split('\n').map(line => line.trim()).find(line => line.length > 3 && !/cupom|cnpj|extrato|valor|total/i.test(line)) || '';

  return {
    data,
    valor,
    cnpj,
    formaPagamento,
    estabelecimento: firstLine.slice(0, 80),
    categoria: inferCategory(clean),
    texto: text || ''
  };
}

function inferCategory(text) {
  const lower = String(text || '').toLowerCase();
  if (/mercado|supermercado|atacad|alimento/.test(lower)) return 'Mercado';
  if (/posto|gasolina|combustivel|combustível|etanol|diesel/.test(lower)) return 'Combustível';
  if (/pix recebido|recebido|transfer[eê]ncia recebida|cr[eé]dito em conta/.test(lower)) return 'Pix recebido';
  if (/farmacia|farmácia|drogaria/.test(lower)) return 'Farmácia';
  if (/ifood|restaurante|lanche|pizza|padaria/.test(lower)) return 'Alimentação';
  return 'Comprovante';
}

async function fileToImage(file) {
  if (!file) throw new Error('Nenhum arquivo selecionado.');
  if (file.type === 'application/pdf') {
    if (!window.pdfjsLib) throw new Error('PDF.js não carregou. Verifique sua internet.');
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    const buffer = await file.arrayBuffer();
    const pdf = await window.pdfjsLib.getDocument({ data: buffer }).promise;
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    return canvas;
  }

  if (!file.type.startsWith('image/')) throw new Error('Envie uma imagem ou PDF.');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    const maxWidth = 1600;
    const scale = Math.min(1, maxWidth / image.naturalWidth);
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function runOCR(source) {
  if (!window.Tesseract) throw new Error('Tesseract.js não carregou. Verifique sua internet.');
  setSyncStatus('Lendo comprovante...', '');
  const result = await window.Tesseract.recognize(source, 'por+eng');
  setSyncStatus('OCR concluído', 'ok');
  return result?.data?.text || '';
}

function fillReceiptForm(parsed) {
  const form = qs('#receiptForm');
  if (!form) return;
  Object.entries(parsed).forEach(([key, value]) => {
    if (form.elements[key]) form.elements[key].value = value || '';
  });
  const text = String(parsed.texto || '').toLowerCase();
  form.elements.tipoLancamento.value = /recebido|entrada|sal[aá]rio|comiss[aã]o|cr[eé]dito em conta/.test(text) ? 'receita' : 'gasto';
}

function bindReceipt() {
  qs('#receiptFile')?.addEventListener('change', event => {
    selectedReceiptFile = event.target.files?.[0] || null;
    const preview = qs('#receiptPreview');
    if (preview) preview.innerHTML = selectedReceiptFile
      ? `<div class="mini-item"><b>${escapeHtml(selectedReceiptFile.name)}</b><span>${Math.round(selectedReceiptFile.size / 1024)} KB</span></div>`
      : '';
  });

  qs('#runOcrBtn')?.addEventListener('click', async () => {
    try {
      if (!selectedReceiptFile) {
        toast('Envie um arquivo ou tire uma foto primeiro.', 'warn');
        return;
      }
      const image = await fileToImage(selectedReceiptFile);
      const preview = qs('#receiptPreview');
      if (preview) {
        preview.innerHTML = '';
        preview.appendChild(image.cloneNode(true));
      }
      const text = await runOCR(image);
      fillReceiptForm(parseReceiptText(text));
      toast('Comprovante lido. Revise antes de lançar.', 'ok');
    } catch (error) {
      toast(`Erro ao ler comprovante: ${error.message}`, 'err');
      setSyncStatus('Falha no OCR', 'err');
    }
  });

  qs('#startCameraBtn')?.addEventListener('click', async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Câmera não suportada neste navegador.');
      cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      const video = qs('#cameraVideo');
      if (video) video.srcObject = cameraStream;
    } catch (error) {
      toast(`Não foi possível abrir a câmera: ${error.message}. Use GitHub Pages/HTTPS ou envie arquivo.`, 'err');
    }
  });

  qs('#captureBtn')?.addEventListener('click', () => {
    const video = qs('#cameraVideo');
    if (!video?.srcObject) {
      toast('Abra a câmera primeiro.', 'warn');
      return;
    }
    const canvas = qs('#cameraCanvas') || document.createElement('canvas');
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(blob => {
      if (!blob) {
        toast('Não foi possível capturar a foto.', 'err');
        return;
      }
      selectedReceiptFile = new File([blob], `comprovante-${Date.now()}.png`, { type: 'image/png' });
      const preview = qs('#receiptPreview');
      if (preview) preview.innerHTML = `<img src="${canvas.toDataURL('image/png')}" alt="Comprovante capturado">`;
      toast('Foto capturada. Clique em Ler comprovante.', 'ok');
    }, 'image/png', 0.92);
  });

  qs('#stopCameraBtn')?.addEventListener('click', stopCamera);
}

function stopCamera() {
  if (cameraStream) {
    cameraStream.getTracks().forEach(track => track.stop());
    cameraStream = null;
  }
  const video = qs('#cameraVideo');
  if (video) video.srcObject = null;
}

function bindPWA() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./service-worker.js').catch(() => null);
  }

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installPrompt = event;
    qs('#installBtn')?.classList.remove('hidden');
  });

  qs('#installBtn')?.addEventListener('click', async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null;
    qs('#installBtn')?.classList.add('hidden');
  });
}

window.addEventListener('beforeunload', stopCamera);

document.addEventListener('DOMContentLoaded', async () => {
  const monthFilter = qs('#monthFilter');
  if (monthFilter) monthFilter.value = currentMonth();
  bindForms();
  bindGlobalActions();
  bindReceipt();
  bindPWA();
  renderAll();
  if (!state.config.apiUrl) state.config.apiUrl = DEFAULT_API_URL;
  await loadFromServer();
});
