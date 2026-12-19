# Torneio de Dominó · Confraternização CMCP

Site estático (GitHub Pages) para o torneio de dominó em duplas da confraternização do Setor de Licitações e Contratos, com **salas ao vivo** via Supabase.

## Como funciona

1. **Criar sala** (exige login): o organizador cria o torneio e recebe um código de 6 letras (ex.: `QFXEVS`) e um link/QR code.
2. **Organizar** (só o organizador): participantes, pontos por partida, número de mesas, sorteio das duplas e dos confrontos.
3. **Participantes** entram pelo link, QR code ou digitando o código, e acompanham ao vivo a **Chave**, as **Mesas** e as **Duplas**.
4. **Marcar pontos**: em *Mesas → Marcar pontos*, quem está na mesa lança +5, +10, +15, +20, +25, +30, +40, +50 (ou outro valor) para cada dupla, com botão de desfazer. Quando uma dupla atinge a pontuação da partida, aparece *Encerrar partida*: o vencedor avança na chave e o próximo jogo entra sozinho na mesa.
5. **Modo telão**: tela cheia com a chave, o placar das mesas e o QR code da sala.

O organizador entra com a própria conta em qualquer aparelho. Para dar o controle a outra pessoa, use o "Link de organizador" em *Convidar*.

## Configurar o tempo real (Supabase)

Sem configuração o site roda em modo demonstração (a sala só existe no navegador). Para ligar:

1. Em https://supabase.com crie um projeto gratuito.
2. No *SQL Editor*, cole o conteúdo de [`supabase/schema.sql`](supabase/schema.sql) e clique em *Run*.
3. Em *Authentication → Users → Add user*, crie a conta do organizador. Depois rode [`supabase/organizador.sql`](supabase/organizador.sql) com o e-mail dela.
4. Copie a *Project URL* e a chave pública (*publishable* ou *anon*) para [`config.js`](config.js). Nunca use a chave *secret*/*service_role*.

O banco só aceita acesso pelas funções `domino_*`. Com o código da sala dá para ler, marcar/desfazer pontos e encerrar partida que atingiu a pontuação; o resto exige a chave do organizador, conferida no servidor. Projetos gratuitos pausam depois de um período sem uso: reative no painel antes do evento.

## Desenvolvimento

```
python -m http.server 8777
```
