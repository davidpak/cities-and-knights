# Towns and Peasants

A 3D hex-island trading and building game for 2–4 players, online with friends or solo against bots.
(The name lives in `client/src/lib/palette.ts` as `GAME_NAME`.)

**Two games in one.** *Knights and barbarians* (the default; pick it on the start screen or in the lobby) adds the
expansion, with our own names and wording throughout:

- Cities make **commodities** besides resources: paper from forest, cloth from pasture, coin from mountains. The second
  piece you place in setup is a city. First to **13 points** wins.
- Three **city tracks** (trade, politics, science): level n costs n of the track's commodity. Level 3 gives a perk
  (trade commodities 2 for 1; knights of the third strength; a resource of your choice when a roll brings you
  nothing). The first to reach level 4 raises a **metropolis** on a city (2 points); reaching 5 first takes it away.
- **Knights** (three strengths) stand on your roads. Ready one with grain; from your next turn it can move along your
  roads, push a weaker knight away, or chase the robber off. Knights also block other players' roads.
- The **barbarians** sail a step with every ship on the **event die** (the third die). When they land, every city on
  the island is their strength and every ready knight stands against them: held off, the best defender earns a point;
  beaten, whoever gave least loses a city (a walled one loses its wall instead). Metropolises can't be taken.
- **City walls** (2 brick) let you keep two more cards on a 7. The robber stays in the desert until the first landing.
- **Progress cards** (25 kinds, our own set) come from the event die's gates: a gate in a track's colour gives a card to
  everyone whose level in that track is high enough for the red die. Hold four at most; point cards go down at once.
- The **trader**: put it on a tile beside you to trade that tile's resource 2 for 1, and hold a point while it's yours.

**How the table is laid out.** Each part of the table has its own zone.

- **On a computer:** everyone else sits across the top. The barbarians' voyage stands straight up at the board's
  left. The bank's fan, the progress decks, the trade tray and the dice are on its right. Your row runs along the
  bottom: your hand, packed against your three flip charts, which sit in the middle under the board, then your
  progress cards, points and awards. Your pieces, knights and walls wait at the left, above your name.
- **On a phone:** everything is one column. At the top, the voyage stands at the left, and beside it everyone else is
  a list: their name, points and three levels, then their cards, lined up over the progress decks. Below that comes
  the board, then your flip charts with your name beside them (the trade tray takes the charts' place while it's out),
  your hand with the dice at its end, your progress cards, and your pieces. The bottom right is left clear for the
  big buttons.

Your three tracks are desk **flip charts**. Each page shows the level reached, the building it has grown to, and what
the next step costs. Click a chart to take its next step, and the page goes over the top. The barbarians'
**voyage** is a straight sea board in a maple frame. Eight big hexes lie on it, zig-zagging down from the fog at its
top, through seven numbered hexes, to an island with a town. Their longship sails one hex on at each ship on the
event die, and the hexes it has crossed go dark, so how close they are reads at a glance. A signpost on a rock beside
the last hex shows their strength against the knights standing ready. Click a
knight on the board to ready it, click a ready one to pick it up and then where it goes. Click a progress card to see
it close up, with Play when it can be played; if it needs a target, the line at the top says what to click.

Every move is a plain click or button press: the board only shows spots where a move is legal, and the server
decides every result. The board is 3D, tipped a little toward you; two real dice are thrown into a tray beside it.

**Everything is on the table.** Your cards lie in front of you in stacks, only the kinds you hold, side by side in the
usual order (no empty places, no gaps), with your development cards close by and your pieces waiting to be built. The bank sits at the side as one card of each kind, fanned like a hand of cards (a kind's count shows only when it
runs low), with its development deck (or the three progress piles), next to the dice
in their tray. Everyone else's cards lie face down at their places. To do something, you do it to the thing:

- **Build:** click a piece in your supply (the ones you can afford stand on a little mat), then click a white spot.
- **Buy a development card:** click the deck. **Play one:** click it to see it close up, then Play.
- **Trade:** click cards in your hand to put them on the trade tray, and the cards behind the tray for what you want.
  To trade with the bank, click the bank's card you want. To trade with a player, click their cards. The green
  check puts it to everyone; the red cross puts it back. An offer to you shows on your own tray: check or cross.
  While an offer is open, small chips over the tray show each player's answer (✓, ✕ or …); the one who offered
  taps a green chip to trade.
- **Roll:** click the dice. **Rob:** click a tile, then the cards of the player to steal from.

**A roll is easy to follow.** Once the dice land, the roll shows big beside them for a moment (both dice, the total,
and in the expansion what the event die means), the tiles with that number light up (the one under the robber is
ringed red: it gives nothing), and the cards they give come up out of those tiles and fly to whoever gets them.

**Words are kept short**: a few words or an icon, never sentences (an offer to you reads "Ana 1 brick for 1 wool").

On screen there's only whose turn it is, what just happened, the turn button, the tray's check and cross, counts on
the stacks, everyone's name and points, and a History panel you can open.

**On a phone** every button is at least 44 px (Apple's and Google's guidance for fingers), however small the table is
drawn; the tray's buttons, with words, sit down by your thumb next to the turn button. A finger only ever taps:
nothing on the table is picked up by touch, and a tap may wobble a little. There's no hover on a phone, so placing a
piece takes two taps: the first shows it there, the second (on it) places it, and the reach for a spot is a
fingertip wide on screen.

**The things on the table are real objects.** Every card and every piece waiting in your supply is a body in a
physics world (Rapier). When the game changes, the cards that must move fly to their new places and settle there:
they land on their stacks, a stolen card crosses the table and turns over. You can pick any of them up with the mouse
(not by touch), carry it, drop it, or toss it into the others (a card from your hand dropped on the tray goes on the tray). Whatever
comes to rest out of place goes back home a moment later. The board is not physical: pieces on it and the robber are
fixed where they stand. Click a piece in your supply, then a spot, and it flies over and is set down there. The dice are a real throw too,
worked out the moment they're rolled and seeded by the roll's number, so everyone sees the same throw; once it lands,
each die's printing is turned so the server's roll is on top. Clicks never depend on any of this: a click acts on the
pile a thing belongs to, wherever it lies.

The pieces are wooden toys, each one solid piece: a house (square walls under a steep gable), a city (a tall gabled
hall with a lower wing), a square road bar, a turned pawn for the robber, all sawn from a silhouette and sanded round,
with a faint grain under the paint. Stacks of cards are one solid block each in the physics world, as table-top
simulators do it, so twenty paper-thin cards never jitter; a card is a body of its own only while it's loose.

**Fast on any computer.** Measured, not guessed: a frame-cost benchmark on a software GPU (a stand-in for the
weakest hardware) showed where the time goes, and each fix was kept only if it paid.

- Nothing draws while nothing moves: zero frames while you think.
- About 40 draw calls a frame: the island is two, every card on the table one, each kind of piece one (on the board
  and in your supply alike, however many are built), each die one, the trade tray two.
- Cards are drawn top first, so a stack of nineteen costs the GPU about one card: the cards under the top are
  rejected before they're shaded. The table top is drawn last for the same reason.
- Soft shadows take four hardware-filtered samples with no trigonometry (three.js's own take five with a sine, a
  cosine and a noise term each, for every pixel), one on a weak GPU. The shadow map is redrawn only while something
  moves.
- Weak GPUs (integrated Intel, phone and tablet GPUs, software renderers) are recognised by name and start without
  multisampling, at one pixel per CSS pixel, with a smaller shadow map. High-density screens never multisample.
- While things move, the frame time is watched; if frames run long the resolution steps down (and then the shadow
  map), remembered per device. A step that doesn't help is undone, so a display that's simply slow is left alone.
- No shader is compiled mid-game (everything that appears later is drawn once, out of sight, as the table opens),
  the next dice throw is worked out while nothing's happening, and the drawing code allocates nothing per frame.
- The canvas is opaque, and laptops with two GPUs use the faster one.
- The home screen loads without three.js; the physics engine follows in the background.

## Bots

Five levels, picked on the home screen (solo) or per bot in a room (tap its level to change it):

- **Easy** builds whatever it can afford, trades at random and now and then forgets to build.
- **Normal** plans: every goal (a city, a settlement and the roads to it, a card, the longest road, a city
  improvement, a knight) is weighed by points and production against the rounds it would take to afford.
- **Hard** plans tightly, trades only when a trade speeds its plan, won't help whoever is ahead, aims the robber at
  the leader and spends down before a 7 can cut its hand.
- **Expert** also counts every card it sees change hands (so it knows who holds what, times its monopolies and asks
  the right player), looks ahead in the opening draft for a second corner that fits its first, and bargains: it asks
  two for one before settling for one for one.
- **Master** is Expert with a trained network looking over its shoulder (see Training below): the network overrules
  Expert's move where it sees a clearly better one, and has a say in offers, answers and discards. Against three
  Experts it wins about 57% of base games and 68% of expansion games. The networks live on the server
  (`server/trained.ts`, `train/best.net` and `train/kbest.net`), so a solo game against Master is played there, not
  in the browser; they were taught at tables of four, and at a smaller table Master plays as Expert.

Each bot at the table also has a way of playing: Bramble holds grudges (it remembers who robbed it, puts the robber
on them, and won't trade with them, even when that costs it), Clover trades all day and pays over the odds, Wren
builds roads, Flint keeps knights and fights for the largest army, Pip sneaks cards, Juniper buys cards and climbs
science, Moss plays it straight.

`npx tsx shared/tourney.ts 200 base expert hard hard hard` plays bots against each other (seats rotate). In 4-player
base games a fair share is 25%: Easy wins about 1% against three Normals, Normal and Hard about 55% against three of
the level below, and Expert about 46% against three Hards.

### Making the bots better, and knowing it

No change to the bots goes in on a feeling. Two checks:

- **The arena** (`npx tsx train/arena.ts 400 knights HEAD expert`): the bot in the working tree plays the bot as it
  was at a git ref, on the same boards and dice, in each of the four seats in turn (one challenger, three of the old
  bot). It prints the challenger's share of wins with its 95% interval: 25% is even, and it is only stronger if the
  whole interval is above 25%. A game takes about a second, so 400 boards (1,600 games) take about a quarter of an
  hour on four cores.
- **The blunder file** (`shared/blunders.test.ts`, part of `npm test`): moves no bot above Easy may ever make, each
  one seen at the table or found by looking for a choice left to chance. A dumb move spotted in play becomes a
  test here first, then gets fixed.

The rule for a bot's choice: weigh every option the rules allow by the position it leads to (what everyone's
towns make, who we'd hold back), and take the best. Nothing is picked at random above Easy, and a card that would
do nothing is kept.

### Training

`npm run train` trains a player and measures it, generation after generation, until stopped (started again, it
carries on). It needs Rust (`cargo`) as well as Node. Everything is played on the real engine, trades included.

The player being trained is Expert with a network looking over its shoulder: Expert chooses each move, the network
judges every move the seat could make instead (its chance of winning from the position after it), and overrules
Expert only where one looks better by a clear margin twice: at a glance, and again with the turn rehearsed to its
end both ways (Expert playing out the rest), where the network knows positions best. It has the same kind of say in
trades (yes or no to an offer, and offers of its own) and in what it discards. So it starts level with Expert, and
whatever the network learns can only show by beating it. (A network playing alone, taught the same way, wins about 1% at this scale: it
has never seen what its own mistakes cost. That is the route `sim/src/bin/train.rs` takes, with self-play in the
fast simulator; it needs far more games.)

- **Generation 0** watches Expert: thousands of Expert games, each position kept with who went on to win.
- **Each generation after** plays the trained player in one to four seats with Expert in the rest. Now and then
  the network's favourite move is tried even where it isn't sure: that is how it finds out whether it was right.
- **Learning** (`sim/src/bin/learn.rs`) sees every position turned and mirrored at random (the board's twelve
  symmetries, `sim/symmetry.json`), for eight passes on a fixed curve of rates; the network kept is the one that
  was best at games held back from it.
  It learns towards a blend: who won, and in equal part each seat's share of the final points. A win is one bit a
  game and mostly dice; the points say how close everyone came. On the same 9,000 games, a network taught who won
  alone played level with Expert at best (23.5% of 1,600); taught the blend it won 26.4% of 4,800 games on boards
  it had never seen (90% range 25.3 to 27.4): the first clear step past Expert.
- **Measuring** (`train/vs-expert.ts`): one seat against three Experts, every seat over the same boards and dice, on
  boards never played before. 25% is level. With the network switched off the same seat reads 24.1% of 1,600 games,
  so the measure is fair.

### Every game on record

A game is kept whole as who sat down, the seed and every move in order (`shared/record.ts`). The engine is exact
about chance, so playing a record back gives the whole table again at every step: the board, every hand, every
card. A game is a few kilobytes.

- **Games on the site** are kept as they end (and ones left part-way, if enough was played), a line each in
  `DATA_DIR/games/<month>.jsonl`. `GET /api/games` with the lab's token lists the months;
  `GET /api/games?month=2026-12` returns that month's games.
- **Training games** are kept beside their positions (`g<N>.games.jsonl.gz`), with a mark on each move that was
  tried to see what it leads to.
- **`npx tsx train/moves.ts best.net g*.games.jsonl.gz`** asks the records which moves win: for each kind of move,
  how often the player who made it went on to win, against what the network gave them just before it. It is also
  how the network's own blind spots show: a kind of move that keeps beating its expectation is one it under-rates.
  (The first run showed it under-rating a hand that can build; the network is now told what a player can afford.)
- **`npx tsx train/encode-games.ts out.bin g*.games.jsonl.gz`** rebuilds the positions to learn from out of the
  records, so when what the network sees changes, the games needn't be played again.

`sim/runs/league/league.json` holds every generation's result and `best.net` the best network so far. The best one
trained so far is kept in the repo as `train/best.net`: against three Experts it wins 57.7% of 3,200 games on boards
set apart from the ones it was chosen and tuned on (`npx tsx train/vs-expert.ts train/best.net 3200 555000555 4
guided:0.01:0.004:0.008:-1:0.004`). What moved it, in order: learning from final points as well as who won (level with Expert to 28%);
the margin coming down from 0.03 to 0.02 once 57,000 games were behind it (to 31%); a network twice as wide, 512 a
layer for 256, taught from nothing with the margin at 0.01 (to 35%); and that network taught on all 97,000 games
on record and not just the newest 38,000 (to 36%, and clearly better at saying who wins games it hasn't seen).
Then, with the same network, giving it a say in more of the seat (on one set of 3,200 boards: 35.5% with a say in
its own moves alone): answering offers and making its own, each judged by whether the hand after the swap looks
better than the hand before (to 46.3%), and choosing its own discards (to 48.8%). Trading was where Expert had most
to learn. Then the teaching itself: the learner used to halve its rate each time the held-back games stopped
improving, and one noisy check in five was enough to freeze it by the third pass. On a fixed curve (up, then down
a half-cosine over eight passes, at twice the rate) the same 117,000 games give a network that predicts unseen
games at a loss of 1.054 where the old way gave 1.067, and wins 56.4% where that one won 48.0% on the same boards.
A generation of 20,000 games played that way, trades and all, and learned from with the rest (137,000) added two
points more: 57.5% over two sets of boards where the one before read 55.5%.
What did not: more generations at one setting (ten in a row at 0.03 read 28 to 30%, five at 0.02 read 30 to 32%,
and by the end the learning step was handing back the network it was given), averaging the weights of several
generations, two networks' judgements averaged (taught on the same games, they make the same mistakes), 20,000
more games on top of 97,000 (35.1% where the network before read 36.4%), and letting it call off a swap Expert had
offered. So
the league now teaches a new network from nothing each generation, on every game so far. With
`LAB_URL` (the site's address) and `LAB_TOKEN` set, each generation also shows on the site's `/lab` page.

Where it stands: the base-game player has levelled off at about 57%. A network half as wide again (768 a layer)
predicts unseen games no better on the same 137,000 (a loss of 1.0526 against 1.0539) for twice the teaching time,
and a generation of 20,000 more games read 57.5% over two sets of boards where the one before read 57.0%. The
network playing alone, without Expert to lean on, still wins 34.8%. More of the same will not move it; the next
step is a different kind of player (one that looks ahead), or the expansion, below.

Two things measured on the way, worth knowing: an Expert that never trades with the other players wins 14.5% against
three that do (so a player that can't trade starts ten points down), and a network given three passes over 1,500
games without the symmetries learned those boards by heart and predicted new games worse than guessing.

### Training, the expansion

The same idea for the expansion, in its own files, on the real engine with every rule in play:

- `train/knights.ts`: what the network sees (2,192 numbers from one seat's side of the table: the board, knights,
  walls, the three tracks, the barbarians, progress cards held) and the moves a seat could make. Moves whose
  outcome the player can't know (the dice, a card taken unseen) are never rehearsed or overruled.
- `train/kseat.ts`: the guided seat. Expert chooses; the network overrules it by a margin, with the turn rehearsed
  both ways, and has a say in offers, answers and discards (`--say margin:answers:offers:discard`).
- `train/kplay.ts`: games to learn from (kept whole as records too) and the measurement against three Experts.
- `train/kleague.ts`: a generation in one go: games, a network taught from nothing on every game so far, measured
  on fresh boards. Results in `sim/runs/knights/league.json`.

```sh
npx tsx train/ksymmetry.ts                                    # once: the board's symmetries for these inputs
(cd sim && cargo build --release --bin learn)
npx tsx train/kleague.ts --gens 1 --say 0.02:0.004:0.008:0.004
```

Against three Experts, 3,200 games on boards not played before (25% is level):

| Generation | Games learned from | The network's say | Wins |
|---|---|---|---|
| 0 (Expert's games alone) | 20,000 | its own moves | 44.1% |
| 1 | 32,000 | its own moves | 49.2% |
| 2 | 44,000 | its own moves | 51.0% |
| 3 | 56,000 | and offers, answers, discards | 68.6% |
| 4 | 68,000 | and offers, answers, discards | 68.7% |

Generation 4's network is kept in the repo as `train/kbest.net`
(`npx tsx train/kplay.ts vs train/kbest.net 3200 824254 --say 0.02:0.004:0.008:0.004`).

What moved it: the say in trading. With generation 2's network on one set of boards: 51.0% with a say in its own
moves, 56.7% answering offers too, 63.9% making offers of its own, 66.0% choosing its own discards. As in the
base game, trading is where Expert has most to learn. Counted over 40 games, nearly all the network's changes
are there (offers of its own, 184 of Expert's yeses made noes and 149 noes made yeses, 71 of 111 discards
changed); in building and knights it overrules Expert two or three times a game.

What did not, once generation 3 was in: another generation of 12,000 games (68.7% after 68.6%); the thresholds
(the margin at 0.01 or 0.02, the trading thresholds from nothing to twice as wide: 66.0 to 68.7% on one set of
boards, in no order); and a network taught half towards an earlier network's reading of each position
(`learn --teacher`: 68.9% on two sets of boards where generation 4 read 68.7% on both). So this player has
levelled off at about 68%, and what is left to gain is in the building, where the network seldom sees far enough
past Expert to overrule it.

## Layout

| Folder | What's in it |
|---|---|
| `shared/` | The rules (`engine.ts`), the generated board layout (`board.ts`), costs and counts (`rules.ts`), the bots (`bot.ts`, and `tourney.ts` to pit them against each other), the socket protocol, and tests |
| `server/` | Node + socket.io. Rooms, lobby, bots, reconnecting after a refresh. Also serves the built client |
| `client/` | React + react-three-fiber. The 3D table (`src/three/`), the HUD (`src/ui/`), the connection (`src/net.ts`) |

Every size is in `client/src/three/spec.ts` (millimetres, each tagged with its source), and `checkBoard()` in the
same file checks that the parts fit together. `client/src/three/island.ts` merges the board into two meshes.

## Running it

```sh
npm install                       # root: test tools
(cd server && npm install)
(cd client && npm install)

npm run dev:server                # :3001
npm run dev:client                # :5173, talks to :3001
```

Open http://localhost:5173. **Play solo** runs entirely in the browser (the same rules engine, with bots), so it works
without the server.

## Checks

```sh
npm test            # rules: whole bot games checked after every move, every level and personality, and level order
npm run check       # the 3D spec's fit checks; that nothing on the table overlaps (2-4 players, wide and tall);
                    # the physics table headless (stacks lie still, moved cards land, tossed things go home, all sleep);
                    # 30 real dice throws land flat in the tray showing the roll
npm run typecheck   # shared, server and client
npm run e2e         # starts its own server: two players and a bot play two whole games through it, with a dropped
                    # connection, junk messages, "again", a server restart mid-game, and a player leaving mid-game
```

## Pages for looking at things alone

- `?part=board`: a sample game a few turns in (`&seed=`, `&turns=`)
- `?part=check`: the spec's checks beside a straight-down view of the board

## Deploying

- **Railway (everything, recommended):** `railway.json` builds the `Dockerfile` (Node 22: the client, then the server), which
  serves the client on the same address. One URL, solo and online both work, over https (so links copy and the app
  installs on a phone). Add a **volume** to the service, mounted at `/data`, and set `DATA_DIR=/data`: rooms and games
  are saved there as they change, so a redeploy or restart puts everyone straight back in their game. `/health`
  answers with the number of rooms, games and people online (set it as the health check path).
- **Vercel (the client):** import the repo as-is; `vercel.json` builds `client/` from the repo root. Vercel can't run
  the socket server, so set `VITE_SERVER_URL` in the Vercel project to the server's address (the Railway one) for
  online play. Without it, solo works and the home screen says online play is off.

## Rules covered

Setup (two settlements and two roads each, snake order, the second settlement pays), dice and production (with the
bank running short), the robber on a 7 (discard half above 7 cards, move it, steal), roads, settlements and cities
with costs and piece limits, development cards (knight, road building, year of plenty, monopoly, victory point; not
on the turn you buy them, one per turn), harbours (3:1 and 2:1), trading with the bank and with players, Longest Road
(5+, cut by others' settlements), Largest Army (3+), and winning at 10 points on your turn.
