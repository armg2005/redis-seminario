require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const { createClient } = require('redis');
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ============================================================================
// 1. CONEXÃO COM POSTGRESQL (NEON)
// ============================================================================
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

// ============================================================================
// 2. CONEXÃO COM REDIS (UPSTASH)
// ============================================================================
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const redisClient = createClient({
  url: REDIS_URL,
  socket: {
    tls: REDIS_URL.startsWith('rediss://'),
    rejectUnauthorized: false
  }
});

let isRedisConnected = false;

redisClient.on('connect', () => {
  isRedisConnected = true;
  console.log('✅ Conectado ao Redis (Upstash)!');
});

redisClient.on('error', (err) => {
  isRedisConnected = false;
  console.error('⚠️ Erro no Redis (modo fallback para PostgreSQL ativo):', err.message); // 
});

const redisReady = (async () => {
  try {
    await redisClient.connect();
  } catch (err) {
    console.error('⚠️ Não foi possível conectar ao Redis na inicialização.');
  }
})();

app.use('/api', async (req, res, next) => {
  await redisReady;
  next();
});

// ============================================================================
// 3. CONSULTAS AO BANCO DE DADOS (PostgreSQL / Neon)
// ============================================================================
const CACHE_TTL_SECONDS = 30; // 30 segundos para facilitar os testes ao vivo

async function buscarProdutoNoBanco(id) {
  // pg_sleep(1.2) simula uma consulta analítica pesada (JOINs/agregações) no Postgres
  const result = await pool.query(
    `SELECT id, nome, preco, estoque, atualizado_em
     FROM produtos
     WHERE id = $1 AND pg_sleep(1.2) IS NOT NULL`,
    [id]
  );
  return result.rows[0] || null;
}

async function atualizarProdutoNoBanco(id, preco) {
  const result = await pool.query(
    `UPDATE produtos
     SET preco = $1, atualizado_em = NOW()
     WHERE id = $2
     RETURNING id, nome, preco, estoque, atualizado_em`,
    [preco, id]
  );
  return result.rows[0] || null;
}

// ============================================================================
// 4. ROTAS DA API (ESTRATÉGIAS DE CACHE)
// ============================================================================

// Rota de diagnóstico dos serviços
app.get('/api/status', async (req, res) => {
  let dbConnected = false;
  try {
    await pool.query('SELECT 1');
    dbConnected = true;
  } catch (err) {
    console.error('Erro ao verificar conexão com PostgreSQL:', err.message);
  }

  res.json({
    redisConnected: isRedisConnected,
    dbConnected,
    ttlSeconds: CACHE_TTL_SECONDS
  });
});

function enviarMetadadosCache(res, { estrategia, cacheStatus, tempoMs, ttlRestante }) {
  res.set({
    'X-Cache-Strategy': estrategia,
    'X-Cache-Status': cacheStatus,
    'X-Response-Time-Ms': String(tempoMs)
  });
  if (ttlRestante !== null) {
    res.set('X-Cache-Ttl', String(ttlRestante));
  }
}

function enviarErro(res, status, codigo, mensagem) {
  return res.status(status).json({ erro: { codigo, mensagem } });
}

function tratarErro(res, err) {
  console.error('Erro ao processar requisição da API:', err);
  return enviarErro(res, 500, 'ERRO_INTERNO', 'Erro interno do servidor');
}

function validarIdProduto(id) {
  return /^[1-9]\d*$/.test(id);
}

// GET /api/produtos/:id?estrategia=cache-aside|sem-cache
app.get('/api/produtos/:id', async (req, res) => {
  const { id } = req.params;
  const estrategia = req.query.estrategia || 'cache-aside';
  if (!validarIdProduto(id)) {
    return enviarErro(res, 400, 'ID_INVALIDO', 'O ID do produto deve ser um inteiro positivo');
  }
  if (!['cache-aside', 'sem-cache'].includes(estrategia)) {
    return enviarErro(res, 400, 'ESTRATEGIA_INVALIDA', 'Use estrategia=cache-aside ou estrategia=sem-cache');
  }

  try {
    const start = performance.now();
    const cacheKey = `produto:${id}`;
    let produto;
    let cacheStatus = 'BYPASS'; // Indica que não houve consulta ao cache
    let ttlRestante = null;
    let nomeEstrategia = 'Sem Cache (Direto no PostgreSQL)';

    if (estrategia === 'cache-aside') {
      nomeEstrategia = 'Cache-Aside (Lazy Loading)';
      if (isRedisConnected) {
        const cachedData = await redisClient.get(cacheKey);
        if (cachedData) {
          produto = JSON.parse(cachedData);
          ttlRestante = await redisClient.ttl(cacheKey);
          cacheStatus = 'HIT'; // Indica que houve consulta ao cache e encontrou
        }
      }

      if (!produto) {
        produto = await buscarProdutoNoBanco(id);
        if (produto && isRedisConnected) {
          cacheStatus = 'MISS'; // Indica que houve consulta ao cache, mas não encontrou
          await redisClient.setEx(cacheKey, CACHE_TTL_SECONDS, JSON.stringify(produto));
          ttlRestante = CACHE_TTL_SECONDS;
        }
      }
    } else {
      produto = await buscarProdutoNoBanco(id);//
    }

    if (!produto) {
      return enviarErro(res, 404, 'PRODUTO_NAO_ENCONTRADO', 'Produto não encontrado');
    }

    const duration = Math.round(performance.now() - start);
    enviarMetadadosCache(res, {
      estrategia: nomeEstrategia,
      cacheStatus,
      tempoMs: duration,
      ttlRestante
    });
    return res.json(produto);
  } catch (err) {
    return tratarErro(res, err);
  }
});

// PATCH /api/produtos/:id?estrategia=invalidacao|write-through
app.patch('/api/produtos/:id', async (req, res) => {
  const { id } = req.params;
  const estrategia = req.query.estrategia || 'invalidacao';
  const { preco } = req.body || {};

  if (!validarIdProduto(id)) {
    return enviarErro(res, 400, 'ID_INVALIDO', 'O ID do produto deve ser um inteiro positivo');
  }
  if (!['invalidacao', 'write-through'].includes(estrategia)) {
    return enviarErro(res, 400, 'ESTRATEGIA_INVALIDA', 'Use estrategia=invalidacao ou estrategia=write-through');
  }
  if (typeof preco !== 'number' || !Number.isFinite(preco) || preco < 0) {
    return enviarErro(res, 400, 'PRECO_INVALIDO', 'O preço deve ser um número maior ou igual a zero');
  }

  try {
    const start = performance.now();
    const cacheKey = `produto:${id}`;
    const atualizado = await atualizarProdutoNoBanco(id, preco);
    if (!atualizado) {
      return enviarErro(res, 404, 'PRODUTO_NAO_ENCONTRADO', 'Produto não encontrado');
    }

    let cacheStatus;
    let ttlRestante = null;
    let nomeEstrategia;
    if (estrategia === 'write-through') {
      nomeEstrategia = 'Write-Through (Banco + Cache)';
      cacheStatus = 'UPDATED_IN_CACHE';
      if (isRedisConnected) {
        await redisClient.setEx(cacheKey, CACHE_TTL_SECONDS, JSON.stringify(atualizado));
        ttlRestante = CACHE_TTL_SECONDS;
      }
    } else {
      nomeEstrategia = 'Atualização + Invalidação (DEL)';
      cacheStatus = 'INVALIDATED';
      if (isRedisConnected) {
        await redisClient.del(cacheKey);
      }
    }

    const duration = Math.round(performance.now() - start);
    enviarMetadadosCache(res, {
      estrategia: nomeEstrategia,
      cacheStatus,
      tempoMs: duration,
      ttlRestante
    });
    return res.json(atualizado);
  } catch (err) {
    return tratarErro(res, err);
  }
});

app.use('/api', (req, res) => {
  return enviarErro(res, 404, 'ROTA_NAO_ENCONTRADA', 'Rota da API não encontrada');
});

app.use((err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }
  if (err instanceof SyntaxError && 'body' in err) {
    return enviarErro(res, 400, 'JSON_INVALIDO', 'O corpo da requisição deve conter um JSON válido');
  }
  return tratarErro(res, err);
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`🚀 Servidor rodando em http://localhost:${PORT}`);
  });
}

module.exports = app;