# Torneio de Dominó · Confraternização CMCP

Site estático (GitHub Pages) para o torneio de dominó em duplas da confraternização do Setor de Licitações e Contratos, com **salas ao vivo** via Firebase Realtime Database.

## Como funciona

1. **Criar sala**: o organizador cria o torneio e recebe um código de 6 letras (ex.: `QFXEVS`) e um link/QR code.
2. **Organizar** (só o organizador): participantes, pontos por partida, número de mesas, sorteio das duplas e dos confrontos.
3. **Participantes** entram pelo link, QR code ou digitando o código, e acompanham ao vivo a **Chave**, as **Mesas** e as **Duplas**.
4. **Marcar pontos**: em *Mesas → Marcar pontos*, quem está na mesa lança +5, +10, +15, +20, +25, +30, +40, +50 (ou outro valor) para cada dupla, com botão de desfazer. Quando uma dupla atinge a pontuação da partida, aparece *Encerrar partida*: o vencedor avança na chave e o próximo jogo entra sozinho na mesa.
5. **Modo telão**: tela cheia com a chave, o placar das mesas e o QR code da sala.

O aparelho que criou a sala é o organizador. Para organizar também de outro aparelho, use o "Link de organizador" em *Convidar*.

## Configurar o tempo real (Firebase)

Sem configuração o site roda em modo demonstração (a sala só existe no navegador). Para ligar o tempo real:

1. Em https://console.firebase.google.com crie um projeto.
2. *Criação → Realtime Database → Criar banco de dados* (modo bloqueado).
3. Na aba *Regras*, cole o conteúdo de [`database.rules.json`](database.rules.json) e publique.
4. *Configurações do projeto → Seus apps → Web (`</>`)*, registre o app e copie o objeto `firebaseConfig`.
5. Cole esse objeto em [`config.js`](config.js) no lugar de `null` e publique.

## Desenvolvimento

```
python -m http.server 8777
```
