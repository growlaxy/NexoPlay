# NexoPlay

**Seu espaço de jogos de navegador — várias sessões em uma única janela.**

NexoPlay é um aplicativo desktop baseado em Electron que organiza jogos web em sessões locais independentes. Foi desenvolvido com interface própria para acompanhar vários jogos, sem automação de cliques ou ações dentro deles.

## Usar no Windows

1. Abra a seção **Releases** deste repositório.
2. Escolha a versão 1.1.0 (ou uma atualização posterior) e baixe o arquivo portátil de Windows x64 em **Assets/Arquivos**. Não escolha os arquivos automáticos `Source code (zip)` se só deseja jogar.
3. Extraia o ZIP inteiro e abra `NexoPlay.exe` dentro da pasta extraída. Não execute o aplicativo diretamente dentro do ZIP.
4. Clique em **Adicionar jogo**, cole um endereço HTTPS e dê um nome à aba.

O pacote portátil inclui o motor Chromium/Electron. Não exige conta do NexoPlay, Node.js, instalador ou acesso de administrador. O computador deve permanecer ligado enquanto os jogos estiverem rodando.

### Recursos da versão 1.1

- Sessões isoladas, com cookies e armazenamento próprios.
- Modo foco e mosaico com até **nove jogos por página**.
- Área máxima: oculta as barras laterais, de navegação e rodapé.
- Layouts automático, 3+2, 2+3, colunas e linhas.
- Divisórias horizontais e verticais ajustáveis.
- Cabeçalhos opcionais; zoom individual ou coletivo por página.
- Restauração dos perfis salvos e das proporções do mosaico.

Com cinco jogos em uma tela comum, o layout automático usa três jogos em cima e dois embaixo, com alturas proporcionais. Durante o redimensionamento os jogos são ocultados brevemente, mas não são encerrados.

### Atalhos

| Atalho | Ação |
| --- | --- |
| Ctrl+T | Nova sessão |
| Ctrl+L | Endereço |
| Ctrl+Tab / Ctrl+Shift+Tab | Trocar de aba |
| Ctrl+1…9 | Selecionar aba |
| Ctrl+R | Recarregar |
| Ctrl+W | Fechar aba e salvar seu perfil |
| Ctrl+Shift+M | Alternar área máxima no mosaico |
| F11 | Alternar tela inteira |

## Dados locais

No Windows, o aplicativo guarda sua configuração e partições em `%APPDATA%\NexoPlay`. O repositório e as releases não incluem dados de usuários, cookies, senhas ou sessões de jogos. Não envie a pasta de dados ao GitHub.

Cada instalação usa os dados daquele usuário do Windows. Ao atualizar, feche o aplicativo antigo e execute o novo. Não é necessário copiar os perfis manualmente. Os sites podem expirar o login ou impor restrições de acesso a navegadores incorporados; o app não contorna essas restrições. O funcionamento em segundo plano depende do jogo e do sistema.

## Desenvolvimento

Requer Node.js 24 ou posterior. Na pasta que contém `package.json`:

```sh
npm ci
npm start
npm test
```

O Electron usado nesta versão é o 45.8.2. As páginas dos jogos não têm acesso aos módulos Node ou à ponte de comunicação da interface. O código é organizado em:

- `main.js`: janela e sessões Chromium independentes.
- `preload.js`: interface segura de comunicação com o painel.
- `core.js`: dados, validação de URLs e perfis.
- `ui/`: interface, ícones, layouts e redimensionamento.
- `tests/`: testes unitários.
- `scripts/package_windows.py`: empacotamento portátil.

### Gerar uma nova distribuição Windows x64

Com Python 3.10 ou posterior, execute na raiz do projeto:

```sh
python scripts/package_windows.py
```

O script baixa o ZIP oficial do Electron, confere o SHA-256 fixado para esta versão, adiciona os arquivos do NexoPlay e cria o pacote e seu checksum na pasta `dist/`. É possível usar um ZIP oficial já baixado:

```sh
python scripts/package_windows.py --runtime-zip caminho/do/electron-v45.8.2-win32-x64.zip
```

Para compartilhar uma versão nova, faça o commit dos arquivos-fonte (não de `dist/`), crie uma tag correspondente à versão em `package.json` e anexe o ZIP portátil da pasta `dist/` a uma Release do GitHub.

## Validação e segurança

A versão 1.1 passou por 12 testes unitários e testes integrados no Electron em Linux com sessões de teste locais (migração da v1.0, isolamento de cookies, cinco e nove painéis, redimensionamento, zoom, restauração e navegação). O pacote foi produzido para Windows x64, mas o executável e a tela inteira não foram validados em um Windows real no ambiente de desenvolvimento. Teste a versão no seu computador antes de chamar a distribuição de estável. Não desabilite a proteção do sistema para executar o aplicativo.

Electron e Chromium são dependências de terceiros; os avisos e licenças correspondentes permanecem no pacote portátil oficial. O NexoPlay não é afiliado ao IdleDeck nem aos jogos acessados.

**Detalhes adicionais:** consulte `LEIA-ME.txt`.
