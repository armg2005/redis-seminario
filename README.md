# Redis-seminario

Aplicação de demonstração de estratégias de cache com Redis e PostgreSQL, A aplicação simula um pagina de adiministração de uma loja de informatica na parte de adicionar produtos. A API usa rotas orientadas a recursos; a estratégia de cache é selecionada por parâmetro de consulta para facilitar a comparação durante a demonstração.

## Requisitos

- Node.js 18 ou superior
- PostgreSQL com uma tabela `produtos`
- Redis (opcional; a aplicação continua consultando o PostgreSQL quando o Redis não está conectado)

## Instalação e execução

```bash
npm install
cp .env.example .env
```

Configure `DATABASE_URL`, `REDIS_URL` e, se necessário, `PORT` no arquivo `.env`. Depois inicie o servidor:

```bash
npm start
```

A interface da demonstração fica disponível em `http://localhost:3000`.

## API

### Consultar um produto

```http
GET /api/produtos/:id?estrategia=cache-aside
GET /api/produtos/:id?estrategia=sem-cache
```

`cache-aside` é a estratégia padrão. `sem-cache` consulta diretamente o PostgreSQL. A resposta `200` contém a representação do produto, sem metadados da demonstração:

```json
{
  "id": 1,
  "nome": "Notebook",
  "preco": "4299.90",
  "estoque": 10,
  "atualizado_em": "2026-12-04T20:00:00.000Z"
}
```

Os indicadores da demonstração são enviados nos cabeçalhos `X-Cache-Strategy`, `X-Cache-Status` e `X-Response-Time-Ms`. `X-Cache-Ttl` é enviado quando há TTL aplicável.

### Atualizar parcialmente o preço

```http
PATCH /api/produtos/:id?estrategia=invalidacao
PATCH /api/produtos/:id?estrategia=write-through
Content-Type: application/json
```

Corpo:

```json
{ "preco": 4299.90 }
```

`invalidacao` é a estratégia padrão: atualiza o banco e remove a chave do Redis. `write-through` atualiza o banco e grava o produto no cache.

### Diagnóstico

`GET /api/status` informa se PostgreSQL e Redis estão conectados e retorna o TTL configurado para o cache.

### Erros

As respostas de erro usam o formato:

```json
{
  "erro": {
    "codigo": "PRODUTO_NAO_ENCONTRADO",
    "mensagem": "Produto não encontrado"
  }
}
```

IDs inválidos e preços ausentes, negativos ou não numéricos retornam `400`; produtos inexistentes e rotas desconhecidas retornam `404`.

## Limite do escopo REST

A API oferece leitura e atualização parcial de produtos (`GET` e `PATCH`), além de uma rota de diagnóstico. Ela segue convenções REST nessas operações, mas não implementa o CRUD completo: não há criação (`POST`) nem remoção (`DELETE`) de produtos.
