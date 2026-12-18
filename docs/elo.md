# Mario Kart 8 Elo

Elo measures how racers perform against other rated racers in the same private group. Mario Kart 8 has its own pool. **Each race counts on its own**, so a session of four eligible races updates ratings four times. Finishing positions decide Elo, not the session's point totals or the gap between places.

## What counts

- An account has its own solo rating. A shared seat is one competitor with a separate rating for that exact pair of accounts, regardless of member order or display names. Racing together does not change either member's solo rating.
- A race counts if at least two eligible seats enter it. Guests, unrecorded AI racers, and seats that sat out do not affect Elo. For example, if a guest finishes first and two linked seats finish second and fifth, the second-place seat wins the Elo comparison with the fifth-place seat.
- Every competitor starts at **1500** on their first rated race. Their rating is **provisional** until they have five rated races. Provisional racers use the same formula as everyone else.
- All recorded tracks, speeds, and item rules contribute to the same pool. There is no cross-game rating, no rating shared between groups, and no Elo in local-only history.

## How a race changes Elo

For seat A against seat B, use their pre-race ratings to calculate the expected result:

```text
expected = 1 / (1 + 10 ^ ((ratingB - ratingA) / 400))
actual   = 1 if A finishes ahead of B, otherwise 0
```

Mario Kart race placements are unique. For each seat, average `actual − expected` across its eligible opponents and multiply by **32**. This is the seat's rating change. Averaging prevents a larger field from multiplying the rating swing. Apply all changes at once, then use the updated ratings for the next race. The sum of the changes is zero apart from rounding error. The calculator keeps full precision and the app displays one decimal place.

For example, against a 1700-rated opponent, a 1500-rated racer is expected to win with probability about 0.240. If they win, they gain **24.3** points and the opponent loses **24.3**. Beating a 1300-rated opponent from the same 1500 rating instead gains **7.7** points.

## Standings, history, and sync

Statistics shows separate all-time standings for solo players and pairs in the selected group. Statistics filters do not change these standings. A confirmed session's race details show each rated seat's change and resulting rating after each race, plus the net change across the session.

While entering or editing a session, the Elo preview shows the projected change and resulting rating for each entered race and the net change across the session. The current race preview updates as soon as its placements are complete. Cancelling the draft discards the preview. The standings use only the last confirmed group history, so a saved session starts counting toward Elo after successful sync.

The Elo history chart compares up to six solo players or six teams. Choose all time or the last 50 rated races in the group. The horizontal axis follows race order, and the slider shows the date and each selected competitor's rating after that race. A rating stays flat while a competitor sits out. The chart starts a competitor's line after their first rated race and keeps their real rating when zooming into recent results.

The app starts from the group's complete confirmed Mario Kart 8 history. It replays sessions by played timestamp, then by session ID when timestamps match, and races in their saved order. This includes eligible results saved before Elo was introduced. A confirmed edit, backdated import, or deletion can change the ratings and displayed race changes for results that came after it. An account leaving a group does not remove its past results.

Offline, Elo uses the last known confirmed history. A pending or failed save, edit, or deletion does not change the standings. Elo changes are hidden on pending session versions and appear once those versions sync successfully.
