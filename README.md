# NexoPlay

**Seu espaço de jogos de navegador — várias sessões em uma única janela.**

NexoPlay é um aplicativo desktop baseado em Electron que organiza jogos web em sessões locais independentes. Foi desenvolvido com interface própria para acompanhar vários jogos, sem automação de cliques ou ações dentro deles.

## Usar no Windows

1. Abra a seção **Releases** deste repositório.
2. Escolha a versão 1.2.0 (ou uma atualização posterior) e baixe o arquivo portátil de Windows x64 em **Assets/Arquivos**. Não escolha os arquivos automáticos `Source code (zip)` se só deseja jogar.
3. Extraia o ZIP inteiro e abra `NexoPlay.exe` dentro da pasta extraída. Não execute o aplicativo diretamente dentro do ZIP.
4. Clique em **Adicionar jogo**, cole um endereço HTTPS e dê um nome à aba.

O pacote portátil inclui o motor Chromium/Electron. Não exige conta do NexoPlay, Node.js, instalador ou acesso de administrador. O computador deve permanecer ligado enquanto os jogos estiverem rodando.

### Novidades da versão 1.2

- **Área máxima no modo foco:** disponível mesmo com uma única sessão; o botão de tela inteira também fica acessível. Cada modo lembra se deve exibir as barras auxiliares.
- **Aparência e cores:** 8 temas (Azul noite, Grafite, Oceano, Floresta, Ametista, Vinho, Âmbar e Claro), além de cor de fundo personalizada, com prévia e contraste adaptativo.
- **Ordem das abas:** arraste e solte as abas na barra superior ou abra o botão Organizar ordem das abas e use as setas. A ordem altera as posições no mosaico sem recriar sessões.
- **Mosaicos de duas e três abas:** automático, colunas, linhas, maior à esquerda, maior à direita, maior em cima e maior embaixo. A configuração permanece independente por quantidade de jogos, com divisórias ajustáveis. Limites de 2, 3, 4, 5, 6, 8 e 9 jogos por página.
- **Picture-in-Picture:** selecione a sessão e clique em Janela flutuante (PiP). O mesmo jogo passa para uma janela independente, redimensionável, configurada para ficar sempre acima das outras. Feche a janela ou use o botão de PiP novamente para devolvê-la ao app. O mosaico preenche o espaço liberado. Mais de uma sessão pode ter uma janela flutuante; ao reiniciar o NexoPlay, eles retornam à janela principal.

As cores, a ordem das abas e as preferências de mosaico ficam persistidas localmente. Os logins e os identificadores de sessão não são modificados pela atualização ou pela reorganização.

### Demais recursos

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
| Ctrl+W | Fechar aba e salvar seu perfil; devolver uma janela flutuante ao app |
| Ctrl+Shift+M | Alternar área máxima no foco ou no mosaico |
| Alt+Shift+Seta esquerda/direita | Reordenar a aba com foco na barra de abas |
| F11 | Alternar tela inteira |

## Dados locais

No Windows, o aplicativo guarda sua configuração e partições em `%APPDATA%\NexoPlay`. O repositório e as releases não incluem dados de usuários, cookies, senhas ou sessões de jogos. Não envie a pasta de dados ao GitHub.

Cada instalação usa os dados daquele usuário do Windows. Ao atualizar, feche o aplicativo antigo e execute o novo. Se usar o ZIP pequeno de atualização, extraia-o diretamente na pasta que contém `NexoPlay.exe`, confirmando a substituição dos arquivos do programa. Alternativamente, extraia o pacote portátil completo em uma nova pasta. Não é necessário copiar os perfis manualmente. Os sites podem expirar o login ou impor restrições de acesso a navegadores incorporados; o app não contorna essas restrições. O funcionamento em segundo plano depende do jogo e do sistema.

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
- `ui/`: interface, ícones, layouts, redimensionamento e temas.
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

A versão 1.2 passou por 17 testes unitários e testes integrados no Electron em Linux com sessões de teste locais. Os testes cobrem migração das versões anteriores, isolamento de cookies, cinco e nove painéis, redimensionamento, zoom, restauração, navegação, área máxima com uma aba, temas, ordenação, os novos mosaicos, e janela PiP com a mesma página ativa, sem recarregamento.

O pacote foi produzido para Windows x64, mas o executável não foi testado em um Windows real. A abertura, o retorno e a continuidade da sessão PiP foram validados; manter a janela acima de outras aplicações e a tela inteira dependem do gerenciador de janelas e não puderam ser confirmados no ambiente headless. Teste a versão no seu computador antes de chamar a distribuição de estável. Não desabilite a proteção do sistema para executar o aplicativo.

Electron e Chromium são dependências de terceiros; os avisos e licenças correspondentes permanecem no pacote portátil oficial. O NexoPlay não é afiliado ao IdleDeck nem aos jogos acessados.

**Detalhes adicionais:** consulte `LEIA-ME.txt`.
