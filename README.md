# Cardápio online — preto, vermelho e branco

Projeto completo de cardápio online, com servidor e banco de dados SQLite.

O cliente escolhe os itens, monta o pedido e envia pelo WhatsApp. O dono entra na aba **Gerenciar** com senha para cadastrar a loja, o WhatsApp, a taxa de entrega, a chave Pix e adicionar, editar, apagar ou marcar itens como esgotados.

## O que tem no projeto

- `server.js` — servidor Node.js (sem dependências para instalar)
- `public/app.js` e `public/styles.css` — tela do cardápio, tema preto, vermelho e branco
- Banco de dados SQLite, criado automaticamente no primeiro uso
- `Dockerfile` e `docker-compose.yml` — para hospedar com Docker / VPS
- `render.yaml` — configuração pronta para o Render, com disco persistente

## Rodar no seu computador

Pré-requisito: Node.js 22.5 ou mais novo.

1. Descompacte o arquivo ZIP.
2. Copie `.env.example` para `.env` e troque `ADMIN_PASSWORD` por uma senha sua.
3. Na pasta do projeto, rode:

```bash
npm start
```

4. Abra http://localhost:3000
5. Entre na aba **Gerenciar** com a senha, cadastre o WhatsApp da loja e os primeiros itens.

## Hospedar com Docker (VPS, Railway e similares)

1. Crie um arquivo `.env` na pasta do projeto:

```env
ADMIN_PASSWORD=sua-senha-forte
SESSION_SECRET=um-texto-longo-e-aleatorio
```

2. Suba o projeto:

```bash
docker compose up -d --build
```

3. O cardápio fica na porta `3000`. Aponte seu domínio para essa porta, de preferência com HTTPS (por exemplo, com um proxy como Caddy ou Nginx).

O banco fica no volume `cardapio-data`, então os itens continuam salvos quando o container reinicia.

## Hospedar no Render

1. Envie esta pasta para um repositório no GitHub.
2. No Render, escolha **New → Blueprint** e selecione o repositório. O arquivo `render.yaml` já configura o serviço e um disco persistente em `/data`, onde fica o banco.
3. Quando o Render pedir, informe `ADMIN_PASSWORD` com a senha da área Gerenciar.
4. Depois do deploy, abra o endereço do serviço, entre em **Gerenciar** e cadastre a loja e os itens.

> Atenção: em hospedagens sem disco/volume persistente, o arquivo do banco pode ser apagado a cada novo deploy. Por isso este projeto já vem com volume no Docker e disco no Render. Não remova essas configurações.

## Variáveis de ambiente

| Variável | Para que serve |
| --- | --- |
| `ADMIN_PASSWORD` | Senha da aba Gerenciar. Obrigatória. |
| `SESSION_SECRET` | Texto secreto usado para assinar o login. Use um valor longo e aleatório. |
| `PORT` | Porta do servidor. Padrão: `3000`. As hospedagens costumam definir sozinhas. |
| `DATABASE_PATH` | Caminho do arquivo do banco SQLite. Padrão: `./data/cardapio.db`. |

## Primeiro uso

1. Abra a aba **Gerenciar** e faça login.
2. Em **Dados da loja**, informe nome, WhatsApp com DDD, taxa de entrega e chave Pix.
3. Adicione os itens com nome, categoria, preço, descrição e, se quiser, link de uma foto.
4. Compartilhe o endereço do site com os clientes. Ao finalizar, o pedido abre já escrito no WhatsApp da loja, com itens, taxa e total.

## Backup

Faça cópia do arquivo do banco (`cardapio.db`) de tempos em tempos. É ele que guarda os itens e as configurações da loja.
