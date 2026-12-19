# Torneio de Dominó

Página única (HTML + JS, sem dependências) para organizar o torneio de dominó em duplas da confraternização.

## Fluxo

1. **Participantes**: nome do torneio, pontos por partida, número de mesas, disputa de 3º lugar e lista de nomes (dá para colar uma lista). Com número ímpar, adicione um "Coringa".
2. **Duplas**: sorteio aleatório (com animação) que forma as duplas.
3. **Confrontos**: sorteio da chave mata-mata. Se o número de duplas não fecha a chave (4, 8, 16…), algumas duplas sorteadas ganham folga na 1ª rodada.
4. **Chave**: lance o placar de cada jogo e o vencedor avança sozinho. A lista "Próximos jogos" distribui as partidas pelas mesas disponíveis. No fim aparecem campeão, vice e 3º lugar.

## Extras

- **Compartilhar**: gera um link somente leitura com a situação atual da chave, para mandar no grupo.
- **Modo telão**: tela cheia com letras maiores, para projetar.
- **Backup**: baixar/restaurar o torneio em `.json`. Os dados ficam salvos no navegador do organizador (localStorage).

## Hospedagem

Publicado via GitHub Pages a partir da branch `main`.
