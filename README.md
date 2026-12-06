<p align="center">
  <img
    src="./assets/readme/hero.svg"
    width="100%"
    alt="Ballpark: five quick guesses a day. Can you beat the crowd? A drafting-table sheet with a protractor, a ruler and a scatter of dots."
  >
</p>

<p align="center">
  <img
    src="./assets/readme/play.gif"
    width="300"
    alt="One task from start to finish: a scatter of dots is shown for four seconds, hidden, the player slides a guess of 80 and locks it in, and the dots are counted out to the true number, 82, with an ON THE NOSE stamp."
  >
</p>

<p align="center">
  <sub>One task, start to finish: look, guess, lock in, see the truth.</sub>
</p>

<p align="center">
  <img
    src="./assets/readme/task.png"
    width="23%"
    alt="Task screen: a scatter of dots on graph paper, with a number input and slider below."
  >
  <img
    src="./assets/readme/reveal.png"
    width="23%"
    alt="Reveal screen: a protractor shows the true angle of 103 degrees, an ON THE NOSE stamp, and a number line with your guess, the crowd median and the truth."
  >
  <img
    src="./assets/readme/result.png"
    width="23%"
    alt="Day result: 425 out of 500, sharper than 95 percent of players, with a score and bias line for each of the five tasks."
  >
  <img
    src="./assets/readme/morning.png"
    width="23%"
    alt="Morning sheet: for each of yesterday's five tasks, a histogram of everyone's answers with the truth, the crowd median and your answer marked."
  >
</p>

<p align="center">
  <sub
    >Captured from the built game in mock mode, with a simulated crowd (see
    <a href="#development">Development</a>).</sub
  >
</p>

## What it is

Ballpark is a daily estimation game for Reddit. Every day has five quick "guess by eye" tasks (count the dots, read an angle, judge how much is shaded, compare two lengths, estimate an area) and everyone in the subreddit gets the same five. The truth is shown right after each answer, and the subreddit plays as one collective player: the median of everyone's answers is usually sharper than any single person, so the question of the day is whether you beat the crowd.

Everything in this repository was built during the hackathon period.

## How to play

1. Open today's post. The card shows the day number, how many people have played and how the crowd did yesterday.
2. Each task shows its picture for a few seconds (4 s for the dots, 6 s for the rest), then hides it.
3. Set your number with the big input, the slider or the plus and minus buttons, and lock it in. Answers cannot be changed.
4. See the truth drawn on the picture, your error, and, once enough people have answered, where the crowd median landed.
5. After the fifth task you get your score out of 500, whether you beat the crowd, your streak and your bias profile.

One run per day. A new set appears at 00:00 UTC.

## Scoring and the crowd

Each task is worth up to 100 points: `round(100 × max(0, 1 − error / tolerance) ^ 1.5)`.

| Task                | Error measured as     | Tolerance (scores 0 at or beyond) |
| ------------------- | --------------------- | --------------------------------- |
| Count, Length, Area | relative to the truth | 50%                               |
| Share               | percentage points     | 20                                |
| Angle               | degrees               | 35                                |

A small miss keeps most of the points: a 2 point miss on Share is 85. Each answer gets a stamp: `ON THE NOSE` at 90 or more, `BALLPARK` at 50 to 89, `WAY OFF` below 50.

The crowd is the median of all answers for a task, scored by the same rule. You beat the crowd when your day total is higher than the crowd's total. A crowd reading appears once at least three players have answered; before that you still get your own score, the reveal and your profile. There are no bots.

## Reddit features

- **Morning post at 00:00 UTC.** For each of yesterday's tasks: a histogram of all answers with the truth, the crowd median and your own answer marked, how far off the crowd was, and the most accurate players.
- **Pinned summary comment.** The app posts a text summary of the day under the morning post and pins it. The post is stickied too.
- **User flair.** `Sharpest eye` for the best day score and `Beat the crowd` for players who finished above the crowd, both tagged with the day number.
- **Streaks.** Consecutive days played.
- **Bias profile.** Your average signed error per task type over the last 14 days ("over by 12%", "under by 8°"), so the game doubles as eye training.
- **Share your result.** One tap posts a comment like `Ballpark #12 · 412/500 · beat the crowd 3/5 · streak 4` to the thread. Nothing in the game depends on commenting or subscribing.
- **Moderator menu.** Create the day's post, or close the day now.

<p align="center">
  <img
    src="./assets/readme/splash.png"
    width="560"
    alt="The post card in the feed: Ballpark number 11, how many players today, how the crowd did yesterday, and a Play today's five button next to a protractor drawing."
  >
</p>

## How it works

- Devvit Web with TypeScript, Canvas 2D for the pictures, a Node server and Redis. Pictures are drawn in code, with no image files.
- The five tasks are generated from the date by a seeded generator in [`src/shared/tasks.ts`](src/shared/tasks.ts). The same file is used by the client and the server, so everyone gets the same day and both sides agree on the truth and the score.
- The server scores every answer. The client sends only a number; the truth comes back with the locked answer.
- One answer per task per player is enforced atomically (a single Redis `HSETNX`), so double taps and parallel requests cannot overwrite an answer.
- Closing a day is idempotent. A lock prevents two runs at once, the frozen result is written once, and the post, comment and flairs each have a done marker, so a run that stopped halfway is finished by the next call. The scheduled run at 00:00 UTC and the moderator's manual run keep separate markers.

## Development

Requires Node 24 or newer.

```sh
npm install
npm test          # types, lint, unit tests, build
npm run playtest  # run on Reddit (needs a Reddit developer account and devvit login)
```

Preview the whole game in a browser with a simulated crowd, no Reddit needed:

```sh
npm run build:client
python3 -m http.server -d public 5173
```

Then open one of:

- `http://localhost:5173/game.html?mock` for a fresh day with a crowd
- `http://localhost:5173/game.html?mock=first` for a day where you are the first player (no crowd yet)
- `http://localhost:5173/game.html?mock=done` for a finished day
- `http://localhost:5173/game.html?mock=morning` for yesterday's morning sheet
- `http://localhost:5173/splash.html?mock` for the post card

## License

BSD-3-Clause, see [LICENSE](LICENSE).
