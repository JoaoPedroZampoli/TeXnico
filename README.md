# TeXnico

Editor de LaTeX **colaborativo em tempo real**, inspirado no Overleaf e no Prism, para escrever com os amigos.

![Editor do TeXnico com o código LaTeX à esquerda, o PDF compilado à direita e os cursores de duas outras pessoas no texto](docs/screenshots/editor.png)

- ✍️ **Edição simultânea** (Yjs/CRDT): cursores e seleções de cada pessoa, sem conflitos e funcionando offline
- 📄 **Compilação real com TeX Live**: pdfLaTeX, XeLaTeX e LuaLaTeX via `latexmk`, com BibTeX/Biber, TikZ, abnTeX2, babel em português…
- 🔍 **Erros na linha certa**: o log é analisado, os erros aparecem sublinhados no código e você clica para ir até eles
- 🔁 **SyncTeX**: dê dois cliques no PDF para ir ao código, ou use **Ver no PDF** (`Ctrl+Alt+→`) no sentido contrário
- 🗂️ **Vários arquivos e pastas**: arraste para mover, envie imagens/.bib/.tex, escolha o arquivo principal
- 👥 **Compartilhamento**: convite por e-mail ou por link, com permissão de **editor** ou **leitor**
- 💬 **Chat do projeto**, presença de quem está online e em qual arquivo
- 🗨️ **Comentários no texto**: selecione um trecho e clique em **Comentar** (`Ctrl+Alt+M`); responda, resolva e reabra.
  O destaque acompanha o texto enquanto as pessoas editam. Quem só pode ler também comenta
- 🕘 **Histórico de versões**: versões automáticas a cada ~10 minutos de edição e quando todos saem do projeto, versões
  com nome, comparação linha a linha e restauração de um arquivo ou do projeto inteiro (sempre guardando uma cópia antes)
- 🔐 **Login** com e-mail e senha, Google ou GitHub, recuperação de senha e confirmação de e-mail; página **Minha conta** para
  trocar nome e senha ou excluir a conta
- 🛡️ **Permissões ao vivo**: se o dono muda a permissão de alguém ou remove a pessoa, vale na hora, sem recarregar
- 📦 Download do PDF e do código-fonte em `.zip`; modelos de artigo, relatório/TCC e Beamer
- 📱 Funciona no celular (abas Arquivos / Código / PDF)

## Telas

**Comentários presos ao trecho do texto**

![Painel de comentários aberto ao lado do código, com uma pergunta e uma resposta sobre um trecho destacado](docs/screenshots/comentarios.png)

**Histórico de versões com comparação linha a linha**

![Histórico comparando a versão "Primeiro rascunho" com o texto atual, com linhas adicionadas em verde e removidas em vermelho](docs/screenshots/historico.png)

**Painel de projetos e editor no celular**

<p>
  <img src="docs/screenshots/projetos.png" alt="Lista de projetos próprios e compartilhados, com dono e data de modificação" width="70%">
  <img src="docs/screenshots/celular.png" alt="Editor no celular, com as abas Arquivos, Código e PDF embaixo" width="21%">
</p>

## Arquitetura

```
 Navegador ──HTTPS──▶  Site (Next.js)  ── Vercel ou Docker
     │                 login, painel, convites
     │                         │
     │                         ▼
     │                   PostgreSQL  ◀── Neon / Supabase / Docker
     │                         ▲
     └──WSS + HTTPS──▶  Servidor de tempo real + compilação (Docker)
                        Hocuspocus (Yjs) + latexmk/TeX Live + SyncTeX
```

| Pasta             | O que é                                                                      |
| ----------------- | ---------------------------------------------------------------------------- |
| `apps/web`        | Site em Next.js 16: autenticação (Better Auth), painel, editor (CodeMirror 6 + pdf.js) |
| `apps/server`     | Servidor Node: WebSocket de colaboração (Hocuspocus) e API de compilação     |
| `packages/db`     | Schema do banco (Drizzle ORM) e migrações                                    |
| `packages/shared` | Modelo do documento colaborativo (árvore de arquivos no Yjs) e modelos de projeto |

O site e o servidor de compilação ficam separados porque a Vercel não consegue rodar o TeX Live (são gigabytes de
pacotes e cada compilação leva segundos) nem manter WebSockets abertos. O navegador recebe do site um token de curta
duração e o usa para falar direto com o servidor de compilação.

---

## Rodando no seu computador

Requisitos: Node 20+ e Docker.

```bash
npm install
cp .env.example .env            # preencha BETTER_AUTH_SECRET, REALTIME_SECRET e DATA_ENCRYPTION_KEY (openssl rand -base64 32)

# Banco de dados
docker run -d --name texcollab-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=texcollab -p 127.0.0.1:5432:5432 postgres:17-alpine

# Servidor de compilação (imagem com TeX Live; o primeiro build demora)
docker build -t texcollab-server .
docker run -d --name texcollab-server --network host --env-file .env texcollab-server

# Site
npm run dev --workspace=@texcollab/web
```

Abra http://localhost:3000. As migrações do banco rodam sozinhas quando o servidor inicia.

> Quer tudo com um comando só? `docker compose up -d --build` sobe banco, servidor e site
> (defina `BETTER_AUTH_SECRET`, `REALTIME_SECRET` e `DATA_ENCRYPTION_KEY` no `.env`).

---

## Publicando de graça (Vercel + Neon + Oracle Cloud)

Tudo abaixo cabe nos planos gratuitos. Gere três segredos antes de começar:

```bash
openssl rand -base64 32   # BETTER_AUTH_SECRET
openssl rand -base64 32   # REALTIME_SECRET
openssl rand -base64 32   # DATA_ENCRYPTION_KEY (guarde uma cópia: sem ela não dá para abrir os projetos)
```

### 1. Banco de dados — Neon

1. Crie uma conta em [neon.tech](https://neon.tech) e um projeto.
2. Copie a *connection string* (`postgres://…?sslmode=require`). Ela é o seu `DATABASE_URL`.

(O Supabase também serve: use a string de conexão do *pooler*.)

### 2. Servidor de compilação — VM grátis da Oracle Cloud

A camada *Always Free* da Oracle oferece uma VM ARM com até 4 núcleos e 24 GB de RAM, de sobra para compilar LaTeX.
Uma `e2-micro` do Google Cloud também funciona, só que bem mais lenta.

1. Crie uma instância **Ubuntu** (formato *Ampere A1*) e libere as portas **80** e **443** na *Security List* da VCN.
   No Ubuntu da Oracle, libere também no firewall da própria VM:
   ```bash
   sudo iptables -I INPUT -p tcp -m multiport --dports 80,443 -j ACCEPT && sudo netfilter-persistent save
   ```
2. Instale o Docker: `curl -fsSL https://get.docker.com | sudo sh`
3. Clone o repositório e configure:
   ```bash
   git clone <url-do-seu-repo> texnico && cd texnico/deploy
   cp server.env.example server.env
   nano server.env
   ```
   - `SERVER_DOMAIN`: um domínio que aponte para o IP da VM. Sem domínio, use o **sslip.io**: para o IP
     `129.1.2.3`, use `129-1-2-3.sslip.io`.
   - `DATABASE_URL`: a string do Neon.
   - `REALTIME_SECRET`: o segredo gerado acima.
   - `DATA_ENCRYPTION_KEY`: a chave gerada acima. Ela fica **só aqui**, nunca na Vercel nem no Neon.
   - `WEB_ORIGIN`: o endereço do site na Vercel, por exemplo `https://texnico.vercel.app`.
4. Suba o servidor; o Caddy emite o certificado HTTPS automaticamente:
   ```bash
   sudo docker compose -f docker-compose.server.yml up -d --build
   ```
5. Teste: `https://SEU_DOMINIO/health` deve responder `{"ok":true,…}`.

### 3. Site — Vercel

1. Importe o repositório na [Vercel](https://vercel.com/new).
2. Em **Root Directory**, escolha `apps/web`. O framework (Next.js) é detectado sozinho.
3. Em **Environment Variables**, defina:

   | Variável                   | Valor                                              |
   | -------------------------- | -------------------------------------------------- |
   | `DATABASE_URL`             | string do Neon                                     |
   | `BETTER_AUTH_SECRET`       | segredo gerado                                     |
   | `BETTER_AUTH_URL`          | `https://seu-projeto.vercel.app`                   |
   | `REALTIME_SECRET`          | **o mesmo** usado no servidor                      |
   | `NEXT_PUBLIC_REALTIME_URL` | `https://SEU_DOMINIO` (o servidor da etapa 2)      |
   | `RESEND_API_KEY`           | opcional — veja a etapa 5                          |
   | `EMAIL_FROM`               | opcional — veja a etapa 5                          |
   | `CONTACT_EMAIL`            | e-mail de contato mostrado na política de privacidade e nos termos |

4. Faça o deploy. Se mudar o domínio do site depois, atualize `BETTER_AUTH_URL` na Vercel e `WEB_ORIGIN` no servidor.

### 4. Login com Google e GitHub (opcional)

Os botões só aparecem quando as credenciais estão configuradas na Vercel.

- **GitHub**: *Settings → Developer settings → OAuth Apps → New*. Em *Authorization callback URL*, use
  `https://seu-projeto.vercel.app/api/auth/callback/github`. Defina `GITHUB_CLIENT_ID` e `GITHUB_CLIENT_SECRET`.
- **Google**: no [Google Cloud Console](https://console.cloud.google.com/apis/credentials), crie um *OAuth client ID*
  (Web). Em *Authorized redirect URI*, use `https://seu-projeto.vercel.app/api/auth/callback/google`. Defina
  `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET`.

Para testar o login social **no seu computador**, crie apps separados (ou adicione mais uma URL) com
`http://localhost:3000/api/auth/callback/github` e `http://localhost:3000/api/auth/callback/google`, preencha as
variáveis no `.env` da raiz e reinicie o `npm run dev`. Enquanto não estiverem configurados, em modo de
desenvolvimento os botões aparecem desativados com um aviso; em produção ficam ocultos.

### 5. E-mail para recuperar a senha e confirmar contas (recomendado)

O link **Esqueceu a senha?** fica sempre na tela de login, mas só funciona quando o site consegue enviar e-mails; sem isso,
a página orienta a falar com quem administra o site (`CONTACT_EMAIL`). O envio usa o
[Resend](https://resend.com), que tem plano gratuito (3 mil e-mails por mês).

1. Crie uma conta e uma *API key* (permissão *Sending access*). Defina `RESEND_API_KEY` na Vercel.
2. Verifique um domínio em *Domains* e defina `EMAIL_FROM`, por exemplo `TeXnico <nao-responda@seudominio.com>`. Sem
   domínio próprio, o Resend só entrega para o e-mail da sua própria conta; por isso, sem `EMAIL_FROM`, o site publicado
   se comporta como se não enviasse e-mails.

Com `RESEND_API_KEY` **e** `EMAIL_FROM` definidos, contas com senha precisam confirmar o e-mail antes de entrar (contas
antigas recebem o link no próximo login). Sem os dois, qualquer pessoa pode criar conta com um e-mail que não é dela.

Para dificultar que alguém use o site para encher a caixa de outra pessoa ou gastar a cota do Resend, cada conta recebe no máximo 3
e-mails de cada tipo enquanto o link vale (1 hora para a senha, 24 horas para a confirmação), e cada endereço IP pode criar
30 contas e fazer 10 pedidos de redefinição de senha por hora.

No seu computador, sem `RESEND_API_KEY`, o e-mail não é enviado: o link aparece no terminal em que o site está rodando.

O link de redefinição de senha vale por 1 hora e só pode ser usado uma vez. Ao trocar a senha, a pessoa sai de todos os outros dispositivos;
um editor que esteja aberto neles é desconectado em até um minuto.
Quem só usava Google ou GitHub também pode usar esse caminho para criar uma senha.

### Alternativa: tudo numa VPS só

Na mesma VM da Oracle dá para rodar também o site e o banco com `docker compose up -d --build` (arquivo
`docker-compose.yml` na raiz), dispensando a Vercel e o Neon. Defina `PUBLIC_WEB_URL` e `PUBLIC_REALTIME_URL` no
`.env` e coloque um proxy HTTPS (Caddy, por exemplo) na frente das portas 3000 e 4000.

### Atualizando um site que já está no ar

Aplique as migrações do banco **antes** de a versão nova do site entrar no ar. A Vercel publica sozinha a cada mudança na
`main`, e o servidor de compilação só cria as tabelas novas quando é atualizado; nesse intervalo, o login pode parar.

1. No seu computador, na branch com a versão nova e antes do merge, aponte para o banco de produção e rode a migração:
   ```bash
   DATABASE_URL='<string do Neon>' npm run db:migrate
   ```
   No PowerShell: `$env:DATABASE_URL='<string do Neon>'; npm run db:migrate; Remove-Item Env:DATABASE_URL`
2. Faça o merge na `main`; a Vercel publica o site.
3. Na VM, na pasta `deploy`, rode `git pull` e compare o seu `server.env` com o `server.env.example`: uma variável
   obrigatória que falte impede o servidor de iniciar. Quem publicou antes da criptografia precisa acrescentar
   `DATA_ENCRYPTION_KEY` (gere com `openssl rand -base64 32` e **guarde uma cópia**: sem ela não dá para abrir os projetos).
4. Atualize o servidor: `sudo docker compose -f docker-compose.server.yml up -d --build`.

---

## Configuração do servidor de compilação

| Variável                  | Padrão                  | Descrição                                       |
| ------------------------- | ----------------------- | ----------------------------------------------- |
| `PORT`                    | `4000`                  | Porta HTTP/WebSocket                            |
| `DATA_ENCRYPTION_KEY`     | obrigatória             | Chave que cifra os projetos no banco (veja abaixo) |
| `DATA_ENCRYPTION_KEY_PREVIOUS` | —                  | Chave anterior, só durante uma troca de chave   |
| `WEB_ORIGIN`              | `http://localhost:3000` | Origens do site autorizadas (separadas por vírgula) |
| `COMPILE_TIMEOUT_SECONDS` | `90`                    | Tempo máximo de uma compilação                  |
| `MAX_CONCURRENT_COMPILES` | `2`                     | Compilações simultâneas (as demais aguardam na fila) |
| `MAX_UPLOAD_MB`           | `15`                    | Tamanho máximo de cada arquivo enviado          |
| `MAX_STORAGE_MB`          | `500`                   | Total de arquivos enviados por dono de projeto, contando os guardados por versões antigas |
| `RUN_MIGRATIONS`          | `true`                  | Aplica as migrações do banco ao iniciar         |
| `VERSION_INTERVAL_MINUTES`| `10`                    | Intervalo mínimo entre versões automáticas      |
| `MAX_AUTO_VERSIONS`       | `200`                   | Versões automáticas guardadas por projeto (as com nome nunca são apagadas) |

A imagem Docker inclui `texlive-fonts-extra` (~1 GB). Para uma imagem menor:
`docker build --build-arg TEXLIVE_FONTS_EXTRA= -t texcollab-server .`

**Criptografia no banco:** o servidor cifra os projetos (textos, chat e comentários), as versões e os arquivos enviados
com AES-256-GCM antes de gravar. Quem conseguir uma cópia do banco, ou acesso à Vercel, não lê esse conteúdo. Não é
criptografia de ponta a ponta: quem controla o servidor de compilação tem a chave.

- **Continua legível no banco:** nome, e-mail e sessões das contas, nomes dos projetos e das versões, quem participa de
  cada projeto, tipo e tamanho dos arquivos, datas, e o modelo inicial de um projeto novo até a primeira alteração.
- **Guarde uma cópia da chave** em um gerenciador de senhas. Sem ela, os projetos não podem ser recuperados, nem por backup.
- **Dados antigos** são cifrados quando o servidor inicia. Backups feitos antes disso continuam sem criptografia.
- **Para trocar a chave:** pare o servidor, passe a atual para `DATA_ENCRYPTION_KEY_PREVIOUS`, coloque a nova em
  `DATA_ENCRYPTION_KEY` e inicie. Tudo é cifrado de novo na inicialização; depois, remova a anterior.

**Segurança da compilação:** o `latexmk` roda só com o *shell-escape restrito* do TeX Live (lista fixa de ferramentas
seguras, como `epstopdf`), sem arquivos de configuração do projeto (`-norc`),
com leitura e escrita restritas à pasta do projeto (`openin_any=p`/`openout_any=p`), com limite de tempo, como
usuário sem privilégios e sem receber as variáveis de ambiente com segredos. A cópia que fica em disco é apagada quando o
projeto é excluído ou passa uma semana sem compilar. No LuaLaTeX, documentos também podem ler `/usr/share`
(arquivos públicos do TeX Live), porque o carregador de fontes precisa disso; cada projeto tem seu próprio cache de fontes. O compilador ainda divide o contêiner com o servidor. É uma proteção adequada para um grupo de amigos, mas não para abrir o site a qualquer pessoa.

## Limitações conhecidas e próximos passos

- O histórico guarda arquivos, texto e configurações; chat e comentários não entram nas versões (e não são
  afetados ao restaurar). Arquivos enviados (imagens, PDFs) ficam guardados enquanto alguma versão os usar;
  para liberar espaço, o dono do projeto pode excluir versões antigas no histórico.
- Assistente de IA (como no Prism): ficou de fora por enquanto.

Para trocar o nome do app, edite `APP_NAME` em `apps/web/src/lib/config.ts`. A imagem de prévia dos links
(`apps/web/src/app/opengraph-image.png`) tem o nome desenhado e precisa ser refeita.

Antes de publicar, revise os textos de `apps/web/src/app/privacidade` e `apps/web/src/app/termos`.
