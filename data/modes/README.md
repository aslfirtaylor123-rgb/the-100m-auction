# Curated player pools

Two game modes use lists maintained by hand rather than a live feed:

| File | Mode |
| --- | --- |
| `world-legends.csv` | World Football — Top 300 Players Ever |
| `pl-legends.csv` | Premier League — All-Time Top 300 |

`editions.json` holds each list's edition name, the date it was last reviewed and the
ranking text players see in the lobby.

## Columns

```
rank,player_id,name,full_name,club,club_name,era,positions
```

- `rank`: 1 is the best. The game uses exactly 300 rows, in rank order.
- `player_id`: a stable, unique slug, such as `thierry-henry`. Don't reuse an ID for a different person.
- `club` / `club_name`: the **representative club**, meaning the club the player is most
  associated with. It is shown on the auction card. `club` is a short code that sets the
  card's accent colour (`public/clubs.js`); unknown codes fall back to grey.
- `era`: the decades the player was active, for example `1990s–2010s`. For the Premier
  League list, this means the decades of the player's **Premier League** career.
- `positions`: detailed positions separated by `|`. Use only `GK RB CB LB DM CM AM RW ST LW`.
  List every position the player genuinely played in a 4-3-3 at a high level, because
  multi-position players make the pool easier to fill.

## Selection criteria

### World Football — Top 300 Players Ever

- Every league and every era, from the 1920s to today. Active players qualify, but they
  must already have a body of work at the very top level.
- The ranking weighs:
  - peak level;
  - longevity;
  - major honours: the World Cup, continental championships, the European Cup or
    Champions League, the Copa Libertadores and league titles;
  - individual awards, such as the Ballon d'Or;
  - influence on how the game is played.
- The list carries one entry per person.
- It is spread across positions so that every room size from 2 to 10 can complete a legal 4-3-3.

### Premier League — All-Time Top 300

- Only Premier League football counts, from August 1992 onwards. A player's career
  elsewhere does not lift his ranking.
- The ranking weighs:
  - Premier League titles;
  - appearances and longevity;
  - goals and assists;
  - PFA and FWA awards;
  - PFA Team of the Year selections;
  - peak level in the Premier League.
- Current players qualify on what they have done in the Premier League so far.
- The list carries one entry per person.

Both lists are editorial judgements. They are not computed from a statistics feed, so expect
to disagree with some placings. That is part of the fun.

## Reviewing or changing a list

The easiest way is through the Data admin page (`/admin`):

1. Choose the mode at the top of the page.
2. Click **Export CSV** to download the list currently in use.
3. Edit it in any spreadsheet program and keep the same columns.
4. Use **CSV import** and choose **Replace the whole player list**. The import is
   rejected if it has fewer than 300 valid rows, if the same person appears twice, or if
   any player has no playable position.
5. To change only positions, import a CSV with `player_id,positions` and choose
   **Correct positions only**.

An imported list takes over from the bundled file for new rooms. Rooms that have already
started keep the snapshot they began with. You can switch back to the bundled list from
the admin page.

To change the bundled file itself, edit the CSV here and redeploy. Then run `npm test`:
the tests check for exactly 300 unique players and enough players in each position for
ten managers.
