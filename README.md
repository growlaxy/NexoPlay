# NexoPlay 1.4

O NexoPlay organiza jogos de navegador em uma janela para Windows. Você pode manter várias contas do mesmo jogo em sessões independentes, acompanhar até nove jogos por página no mosaico e destacar uma partida numa janela flutuante.

## Usar ou atualizar no Windows x64

1. Baixe o pacote **NexoPlay-1.4-Windows.zip** na seção **Releases** do repositório, em **Assets**. Os pacotes automáticos “Source code” contêm apenas o projeto.
2. Salve seu progresso e feche o NexoPlay antigo, inclusive as janelas flutuantes.
3. Clique com o botão direito no ZIP, escolha **Extrair tudo** e use uma pasta nova. Mantenha todos os arquivos juntos.
4. Abra **NexoPlay.exe** na pasta extraída. A versão 1.4 aparece no painel inicial. Se for seu primeiro acesso, clique em **Adicionar jogo** e cole um endereço HTTPS.

Se estiver usando o pacote leve, extraia o ZIP e abra **Preparar NexoPlay.exe**. Escolha **Sim** para selecionar o executável da versão 1.2 ou 1.3. Escolha **Não** para baixar o motor oficial do GitHub. Ao terminar, entre na nova pasta e abra **NexoPlay.exe**. A versão anterior fica intacta.

O pacote portátil já inclui o Electron. Ele dispensa instalador, Node.js e conta do NexoPlay. A versão nova reutiliza os perfis do mesmo usuário do Windows em `%APPDATA%\NexoPlay`. O site ainda pode pedir um novo login. Para fazer backup, feche o aplicativo e copie essa pasta para um local privado. Não envie os perfis, cookies ou credenciais ao GitHub.

## Desempenho para várias contas

A barra superior mostra o consumo estimado do NexoPlay. Clique em **CPU / RAM** ou na folha **Otimizar** para ver o consumo por aba. Em janelas estreitas, o botão mostra só a folha.

| Objetivo | Ação | Efeito |
| --- | --- | --- |
| Jogar em uma conta e manter as outras abertas | **Otimizar outras abas** | Mantém a selecionada no tamanho normal e reduz as demais para 1×1. |
| Manter todas carregadas sem olhar o mosaico | **Todas em 1×1** | Reduz as abas prontas na janela principal. As janelas PiP continuam intactas. |
| Testar só uma conta | **1×1** na linha da aba | Reduz a área de desenho e pede ao Chromium que descarte recursos em memória sem uso. |
| Reduzir todas as abas com um clique | **Economia máxima** | Coloca abas prontas em 1×1 a 1 FPS. Ao escolher uma aba, ela volta ao tamanho normal. Ao trocar, a anterior volta à economia. PiP fica de fora. |
| Escolher o limite de animação | **Limitar animações em 1×1** | Permite 1, 5, 10, 15 ou 30 FPS em animações compatíveis. O ajuste manual encerra a troca automática da Economia máxima. |
| Voltar a jogar | Clicar na aba ou em **Restaurar tamanhos** | Amplia uma ou todas sem recarregar. |
| Liberar a memória de uma página | **Suspender** e confirmar | Descarrega a página e para o jogo. **Retomar** abre de novo o endereço inicial. |

### Como testar com cinco contas

Deixe as cinco abas em mosaico, observe os indicadores e reduza apenas uma delas. Verifique o progresso ao ampliá-la. Se funcionar, selecione a conta principal e use **Otimizar outras abas**. Espere algumas leituras e compare o consumo na barra superior com o painel fechado. Depois, experimente **Economia máxima**. Confira novamente o progresso. Se o jogo perder velocidade, aumente o limite ou clique em **Restaurar tamanhos**. Nenhuma conta é suspensa automaticamente.

- O tamanho 1×1 corresponde a um pixel lógico de janela por dimensão. A escala do Windows e o zoom da página podem mudar a resolução interna. A página continua carregada e o app mantém os temporizadores em segundo plano habilitados.
- O jogo pode usar resolução fixa, parar quando perde o foco ou depender da taxa de quadros. O limite opcional atua na página principal e pode ser ignorado por motores que usam outras rotinas de desenho. Nada garante economia ou progresso em um site específico. Uma aba ampliada pode até consumir mais recursos do que consumia no mosaico.
- O modo 1×1 e o limite de animações são desativados ao encerrar o app. Abas suspensas permanecem suspensas até você retomá-las. **Salve o progresso antes de suspender**. Dados que só existiam na memória da página podem ser perdidos.
- Os indicadores são atualizados a cada 2,5 segundos. A coleta pausa quando a janela principal é minimizada. A primeira leitura de CPU exige duas amostras. O total considera os processos do aplicativo, inclusive interface, GPU e rede. Cada linha representa o processo principal de uma página. A soma da memória residente pode contar áreas compartilhadas mais de uma vez e diferir do Gerenciador de Tarefas.

## Volume de cada aba

Clique no alto-falante para ajustar cada sessão de **0 a 100%** ou silenciá-la. Os níveis são salvos no perfil. O controle multiplica o volume de áudio e vídeo HTML e das saídas Web Audio compatíveis pelo valor escolhido. Players incorporados e algumas implementações de áudio podem ignorar os níveis intermediários. O mudo nativo atua sobre a aba inteira.

## Extensões por link

### Otimizador para Valor Idle

1. Abra um jogo em **https://valoridle.com.br/** e clique no quebra-cabeça da barra superior.
2. Se quiser usar a extensão em várias contas, marque **Adicionar às 5 abas deste site**. A quantidade exibida acompanha as sessões abertas do mesmo site, exceto as suspensas. O padrão é apenas a conta escolhida.
3. Clique em **Adicionar Otimizador**. Confira a extensão e suas permissões antes de confirmar.
4. Quando o progresso estiver salvo, use **Recarregar aba** ou **Recarregar 5 abas**. Também é possível aguardar a próxima abertura do jogo.
5. Dentro do jogo, clique em **⚔ Otimizador** ou dê foco ao jogo e pressione **Alt+O**.

O [Otimizador para Valor Idle](https://chromewebstore.google.com/detail/otimizador-para-valor-idl/bofnbamnleojaceeaboggidnideieeio) é uma extensão independente da Doufa Dev. Ela analisa o progresso local do jogo e pode aplicar mudanças mediante confirmação. O atalho baixa o pacote da loja quando solicitado. O NexoPlay não distribui a extensão dentro do ZIP e não a instala sozinho.

### Outras extensões

- No mesmo painel, cole o endereço HTTPS da página de uma extensão pública da Chrome Web Store e clique em **Adicionar**. O NexoPlay usa somente o identificador da extensão para solicitar o pacote ao Google.
- A instalação exige que o servidor disponibilize o pacote. A versão 1.4 verifica a assinatura do desenvolvedor, a assinatura de produção da loja e a correspondência do ID antes de preparar a cópia local. A assinatura confirma a origem. Verifique se confia na extensão e em suas permissões.
- Para arquivos locais, use **Abrir ZIP**, arraste o ZIP para o painel ou clique em **Usar pasta**. Use uma versão pronta com um único `manifest.json`, inclusive dentro de uma subpasta. ZIPs locais não têm a verificação de assinatura da loja. Os limites são 64 MB compactados, 128 MB após extração e 4.096 itens.
- O [Electron aceita parte das APIs do Chrome](https://www.electronjs.org/docs/latest/api/extensions). Uma extensão pode ser instalada e mesmo assim depender de funções indisponíveis, como o ícone próprio da barra de ferramentas do Chrome. Pacotes CRX soltos não são aceitos.
- As extensões podem ler e alterar o conteúdo das contas em que são ativadas. Cada sessão mantém a própria lista. Cópias importadas da loja e por ZIP ficam em `%APPDATA%\NexoPlay\ImportedExtensions`. Para atualizar uma cópia, remova a versão anterior da sessão e instale novamente. Não há atualização automática.
- **Usar pasta** mantém o vínculo com a pasta original. Alterações nos arquivos de código serão lidas ao reiniciar. Uma mudança no manifesto exige nova revisão. Remover a extensão da lista preserva o arquivo ou a pasta original.

## Organização da tela

- Use **Área máxima** com uma ou várias abas. Arraste uma aba para alterar a ordem ou use as setas no painel de organização.
- O mosaico tem divisórias ajustáveis e layouts por quantidade de jogos. Com cinco abas, o arranjo automático usa três em cima e duas embaixo em telas comuns. Há opções de destaque para duas ou três abas.
- **Janela flutuante (PiP)** move uma sessão para uma janela redimensionável sobre as demais. Feche a janela para devolver a página ao NexoPlay.
- A paleta oferece oito temas e uma cor de fundo personalizada. As preferências ficam salvas localmente.

| Atalho | Ação |
| --- | --- |
| Ctrl+T / Ctrl+L | Criar sessão / editar endereço |
| Ctrl+Tab / Ctrl+Shift+Tab | Ir à próxima aba / à anterior |
| Ctrl+1…9 | Selecionar uma aba pela posição |
| Ctrl+R | Recarregar a página |
| Ctrl+W | Fechar aba mantendo o perfil ou devolver uma janela PiP ao app |
| Ctrl+Shift+M | Alternar área máxima |
| Alt+Shift+← ou → | Mover a aba com foco na barra superior |
| F11 | Alternar tela inteira |

## Desenvolvimento e distribuição

Instale o Node.js 24 ou posterior para desenvolver. Na pasta de `package.json`, execute os comandos abaixo.

```sh
npm ci
npm test
npm start
```

O projeto usa Electron 45.8.2. Cada página de jogo usa uma sessão persistente própria, com isolamento de contexto, sandbox e integração Node desativada. O script `game-preload.js` adapta o volume e, se solicitado, a frequência de animações no contexto da página, sem expor a ponte interna do painel. O app não automatiza partidas. Use sites confiáveis e respeite as regras de cada jogo.

Com Python 3.10 ou posterior, gere uma distribuição portátil na pasta `dist/`.

```sh
python scripts/package_windows.py
```

O script baixa o motor oficial e verifica o SHA-256 antes de empacotar. Para usar um ZIP oficial que já baixou, acrescente `--runtime-zip caminho/do/electron-v45.8.2-win32-x64.zip`. O nome gerado inclui a versão completa, como `v1.4.0`. A versão compartilhada pode usar o nome curto `v1.4`.

No GitHub, atualize os arquivos da pasta do projeto no mesmo repositório, revise o diff e faça o commit. Para distribuir o aplicativo, crie uma nova release com a tag `v1.4.0` no commit atualizado e anexe o ZIP completo do Windows. Mantenha os executáveis e a pasta `dist/` fora do código-fonte.

## Validação

A versão 1.4 passou por 36 testes unitários. Os testes de integração no Electron em Linux cobriram migração da versão 1.3, isolamento de contas, PiP, volume, animações em 1×1, troca automática de abas, suspensão e restauração. A importação por ZIP foi testada pelo seletor e por arrastar e soltar.

O Otimizador para Valor Idle 1.25.0 foi instalado pelo link da loja. O botão apareceu em cinco páginas de teste do mesmo site e a sexta sessão, de outra origem, permaneceu sem a extensão. Um teste separado confirmou o botão na página pública do Valor Idle, com transporte HTTPS adaptado à rede de testes. Não foram testados login, cálculos da extensão ou progresso de partidas reais.

A distribuição Windows x64 não foi executada em Windows real. As licenças do Electron, Chromium e das bibliotecas de extração acompanham o pacote. O NexoPlay é independente dos jogos, do IdleDeck e das extensões.

### Componentes

- `store.js` lê links da loja e valida pacotes CRX3 conforme o [formato do Chromium](https://chromium.googlesource.com/chromium/src/+/main/components/crx_file/crx3.proto).
- `addon-files.js` extrai pacotes com limites de tamanho. As dependências locais e suas licenças estão em `vendor/`.
- `extensions.js` controla as permissões declaradas, os perfis escolhidos e o carregamento de extensões por sessão.
