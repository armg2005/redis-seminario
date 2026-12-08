function formatarMoeda(valor) {
  return Number(valor).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  });
}

function formatarHora(dataIso) {
  if (!dataIso) return '--';
  const data = new Date(dataIso);
  return isNaN(data.getTime()) ? dataIso : data.toLocaleTimeString('pt-BR');
}

async function lerRespostaJson(res) {
  const texto = await res.text();
  try {
    return JSON.parse(texto);
  } catch {
    const tipo = res.headers.get('content-type') || 'não informado';
    const trecho = texto.trim().slice(0, 160);
    throw new Error(
      `A API respondeu HTTP ${res.status} com conteúdo não JSON (Content-Type: ${tipo}). ` +
      `Verifique se o servidor foi reiniciado com a versão atual. Resposta: ${trecho || '(vazia)'}`
    );
  }
}

async function checkStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await lerRespostaJson(res);
    if (!res.ok) {
      throw new Error(data.erro?.mensagem || `Falha ao consultar status (HTTP ${res.status})`);
    }

    const dbEl = document.getElementById('dbStatus');
    dbEl.textContent = data.dbConnected ? '● PostgreSQL Online' : '● PostgreSQL Offline';
    dbEl.style.color = data.dbConnected ? '#34d399' : '#f87171';

    const redisEl = document.getElementById('redisStatus');
    redisEl.textContent = data.redisConnected ? '● Redis Online' : '● Redis Offline';
    redisEl.style.color = data.redisConnected ? '#34d399' : '#f87171';
  } catch (err) {
    console.error('Erro ao verificar status:', err);
  }
}

function renderizarProduto(produto) {
  document.getElementById('prodNome').textContent = produto.nome;
  document.getElementById('prodPreco').textContent = formatarMoeda(produto.preco);
  document.getElementById('prodId').textContent = `#00${produto.id}`;
  document.getElementById('prodEstoque').textContent = `${produto.estoque} un.`;
  document.getElementById('prodAtualizado').textContent = formatarHora(produto.atualizado_em);
}

async function executar(method, estrategia, body = null) {
  const id = document.getElementById('produtoId').value;
  const badgeEl = document.getElementById('badgeStatus');
  const tempoEl = document.getElementById('tempoResposta');
  const estrategiaEl = document.getElementById('estrategiaAtual');
  const ttlEl = document.getElementById('ttlInfo');
  const out = document.getElementById('jsonOutput');

  badgeEl.textContent = 'CARREGANDO...';
  badgeEl.className = 'cache-badge';
  tempoEl.textContent = '...';

  const options = {
    method,
    headers: { 'Content-Type': 'application/json' }
  };

  if (body) {
    options.body = JSON.stringify(body);
  }

  try {
    const url = `/api/produtos/${encodeURIComponent(id)}?estrategia=${encodeURIComponent(estrategia)}`;
    const res = await fetch(url, options);
    const data = await lerRespostaJson(res);

    if (!res.ok) {
      badgeEl.textContent = 'ERRO';
      badgeEl.className = 'cache-badge BYPASS';
      estrategiaEl.textContent = 'Nenhuma';
      ttlEl.textContent = '';
      out.textContent = JSON.stringify(data, null, 2);
      return;
    }

    // Atualiza o card visual do produto
    renderizarProduto(data);

    // Atualiza os indicadores discretos de cache e latência
    const cacheStatus = res.headers.get('X-Cache-Status') || 'N/A';
    const tempoMs = Number(res.headers.get('X-Response-Time-Ms'));
    const ttlRestante = res.headers.get('X-Cache-Ttl');

    badgeEl.textContent = `CACHE: ${cacheStatus}`;
    badgeEl.className = `cache-badge ${cacheStatus}`;

    estrategiaEl.textContent = res.headers.get('X-Cache-Strategy') || estrategia;
    tempoEl.textContent = Number.isFinite(tempoMs) ? `${tempoMs} ms` : '--';
    tempoEl.style.color = tempoMs < 350 ? '#34d399' : '#f87171';

    ttlEl.textContent = ttlRestante !== null ? `TTL restante: ${ttlRestante}s` : '';
    out.textContent = JSON.stringify(data, null, 2);
  } catch (err) {
    badgeEl.textContent = 'FALHA NA REQUISIÇÃO';
    badgeEl.className = 'cache-badge BYPASS';
    estrategiaEl.textContent = 'Nenhuma';
    ttlEl.textContent = '';
    tempoEl.textContent = 'Erro';
    out.textContent = err.message;
  }
}

function atualizar(tipo) {
  const precoInput = document.getElementById('novoPreco').value;
  if (!precoInput) {
    alert('Digite um novo preço antes de salvar.');
    return;
  }
  executar('PATCH', tipo, { preco: Number(precoInput) });
}

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('btnCacheAside').addEventListener('click', () => {
    executar('GET', 'cache-aside');
  });

  document.getElementById('btnSemCache').addEventListener('click', () => {
    executar('GET', 'sem-cache');
  });

  document.getElementById('btnWriteThrough').addEventListener('click', () => {
    atualizar('write-through');
  });

  document.getElementById('btnInvalidar').addEventListener('click', () => {
    atualizar('invalidacao');
  });

  checkStatus();
  // Já carrega o primeiro produto automaticamente ao abrir a loja
  executar('GET', 'cache-aside');
});