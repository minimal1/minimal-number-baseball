# 숫자야구

친구와 원격으로 즐기는 숫자야구. 1대1 대전과 3·4인 생존전을 지원한다.
프론트는 GitHub Pages에 올리는 단일 HTML 파일이고, 방 관리·턴 진행·판정은
Cloudflare Workers(Durable Objects + WebSocket)가 전담한다.
UI와 연출은 픽셀 카드, 도트 패널, 카드 쾅/결과 텍스트/찢기/색종이 연출,
WebAudio 합성음으로 만들었다.

- 첫 화면은 로비다. 닉네임을 입력하고 `방 만들기`로 새 방을 만들거나,
  `게임 참가`에서 친구에게 받은 4~8자리 코드를 입력해 들어간다.
- 방을 나가면 진행 중인 판은 기권 처리되고 로비로 돌아온다.
- 가운데 `공격 이력` 패널 하나에 모든 공격을 모아 보여준다. 첫 탭은 `전체`,
  이어서 플레이어별 탭이 있고, 각 플레이어 탭은 그 플레이어가 받은 공격만 최신순으로 보여준다.
  각 행에는 `공격자 → 대상`, 숫자 카드, `OUT`/`nS`/`nB`, 자동 투구·K.O. 여부가 나온다.
- 공격 이력 헤더의 `확대`를 누르면 카드 선택 영역을 덮으며 화면 아래까지 펼쳐지고,
  `축소`를 누르면 원래 크기로 돌아온다.
- 방을 만든 첫 플레이어가 방장이다. `게임 시작`은 방장만 누를 수 있고,
  방장이 나가면 남은 플레이어 중 가장 앞 좌석이 방장을 이어받는다.
- 공격 제출은 `PITCH!`. 상대의 공격은 `INCOMING!` 경고와 피격 연출로 구분한다.
- 추측 슬롯 위의 자물쇠를 누르면 그 숫자를 고정해 다음 투구에도 같은 자리에 남길 수 있다.
- 대기방에서 비밀 선택 시간과 공격 시간을 각각 1~5분으로 정할 수 있다. 기본은 1분이다.
- 비밀 선택과 매 턴은 서버가 관리하는 제한 시간. 마지막 10초는 빨갛게 경고한다.
  시간을 넘기면 고정한 자리는 유지한 채 나머지 칸만 랜덤으로 채운 자동 PITCH가 나간다.
- 상대 공격 연출 중에도 메인 화면에서 다음 공격 카드를 미리 고를 수 있다.
- 공격 이력은 패널 안에서만 스크롤되고, 2인은 `전체 / 나 / 상대`,
  3·4인은 `전체 / P1 / P2 / P3 / P4` 탭으로 나뉜다.
- 화면 전체는 뷰포트 높이에 고정되고, 대기방과 공격 이력만 각자 내부에서 스크롤된다.
- 방을 나가면 즉시 기권 처리되고, 연결이 끊기면 15초 유예 후 기권 처리된다.
  유예 안에 같은 pid로 돌아오면 타이머와 판이 그대로 재개된다.
- 공격 결과와 최종 결과는 별도 오버레이로 나눠서 보여준다.
- 지원 기기에서는 카드 선택, 피격, STRIKE/BALL, 승패에 맞춰 짧게 진동한다.
  Firefox 129+와 데스크톱처럼 Vibration API가 없거나 진동 하드웨어가 없는 환경에서는
  화면 흔들림·번쩍임으로 대체된다.

## 구성

```
baseball/
  docs/index.html        프론트 전체 (단일 파일, 빌드 없음)
  worker/
    src/game.js          순수 게임 로직 (서버·테스트 공용)
    src/index.js         Worker 진입점 + Hibernation Durable Object `Room`
    test/                node:test 테스트
    wrangler.toml        DO 바인딩 ROOM, new_sqlite_classes 마이그레이션
    package.json         wrangler devDependency
  README.md
```

## 게임 규칙

### 공통

- 0~9 카드 중 중복 없이 3장 또는 4장을 비밀 숫자로 정한다.
  방 생성자가 자릿수를 정하고 `?d=3|4`로 공유된다.
- 숫자와 위치가 같으면 S, 숫자만 같으면 B, 하나도 없으면 OUT.
- 대기방에서 비밀 선택 시간과 각 턴 시간을 각각 1~5분으로 설정한다. 기본은 1분이다.
  마지막 10초는 빨간 경고가 뜨고, 시간 초과 시 서버가 자동 PITCH를 던진다.
  - 고정(lock)한 숫자와 자리는 자동 PITCH에도 그대로 유지된다.
  - 비밀 숫자 선택도 같은 제한 시간. 시간 초과 시 아직 고르지 않은 비밀 숫자를 서버가 랜덤으로 채운다.
  - 두 사람 모두 비밀 숫자를 정하면 남은 시간과 관계없이 바로 대전이 시작된다.
  - 진행에 필요한 플레이어의 연결이 끊기면 타이머는 멈추고, 15초 안에 돌아오면 재개한다.
  - 15초가 지나면 해당 플레이어는 기권 처리된다.

### 1대1 (`p=2`, 기본)

- 방에 2명이 모두 입장하고 연결되면 `게임 시작` 버튼으로 시작한다. 선공은 랜덤이다.
- 선공이 먼저 맞히면 후공에게 마지막 한 번의 기회가 주어진다.
  - 후공도 맞히면 무승부, 후공이 먼저 맞히면 즉시 후공 승리다. 선공이 마지막 기회를 막으면 선공 승리.
- 한 판 더(rematch)는 양쪽이 모두 눌러야 새 판이 시작된다.
- 한 플레이어가 나가거나 15초 넘게 연결이 끊기면 남은 플레이어가 승리한다.

### 3·4인 생존전 (`p=3|4`)

- 방에 정원(3명 또는 4명)이 모두 입장하고 연결되면 방장이 `게임 시작`을 눌러 시작한다.
  첫 공격자는 랜덤이다.
- 자기 차례에 살아 있는 상대 1명을 로스터에서 지목한 뒤 카드를 골라 PITCH한다.
- 정확히 맞히면 대상이 즉시 탈락한다. 남은 도전자가 1명이 되면 그 플레이어가 우승한다.
- 3인전도 같은 규칙이다. 두 명을 탈락시키면 마지막 생존자가 우승한다.
- 명중하지 못해도 공격 차례는 다음 생존자에게 넘어가고, 지목은 매 턴 새로 한다.
- 3·4인전에는 마지막 기회 규칙이 없다. 생존자가 1명 남는 순간 게임이 끝난다.
- 탈락한 플레이어는 관전 모드로 전환되어 남은 경기와 공격 이력을 볼 수 있다.
- 한 판 더는 탈락한 플레이어를 포함해 참가한 전원이 눌러야 시작된다.
- 나가거나 15초 넘게 연결이 끊긴 플레이어는 탈락 처리된다.
- 가운데 `공격 이력`의 `전체` 탭은 모든 플레이어의 공격·명중·K.O.·자동 투구를,
  플레이어 탭은 그 플레이어가 받은 공격만 최신순으로 보여준다.

## 로컬 실행

### 1) Worker

```bash
cd worker
npm install
npm run dev
```

`http://127.0.0.1:8787` 에서 WebSocket 서버가 뜬다. (`/ws?room=CODE&d=4&p=2`)

### 2) 프론트

```bash
cd docs
python3 -m http.server 8000
```

- 1대1: 첫 탭에서 `http://localhost:8000/` 을 열고 닉네임을 입력한 뒤 `방 만들기`를 누른다.
  나머지 탭에서는 `게임 참가`를 눌러 방 코드를 입력한다.
- 3인·4인: 첫 탭을 `http://localhost:8000/?p=3` 또는 `?p=4` 로 열어 방을 만들거나,
  대기방에서 `3인`/`4인`을 눌러 새 방을 만든 뒤 코드를 공유한다.
- `localhost`/`127.0.0.1`에서는 방에 들어갈 때 자동으로 `ws://<host>:8787` 에 접속한다.
- pid가 sessionStorage에 저장되므로 탭마다 다른 플레이어로 인식된다.

초대 링크(`?room=CODE`)로 들어오면 로비의 참가 코드 칸에 코드가 미리 채워진다.
방의 인원 수는 첫 입장자의 `p` 값으로 정해진다.

## 데모 모드

- `?demo=1` 로 열면 로비에서 방을 만들었을 때 서버 없이 1대1 CPU와 대전하며 UI/연출을 확인할 수 있다.
- `?demo=1&p=3`·`?demo=1&p=4` 는 나 1명 + CPU 2~3명으로 생존전을 체험한다.
- `WORKER_URL`이 비어 있고 localhost가 아닌 경우에도 자동으로 데모 모드로 동작한다.
- 데모에서도 비밀 선택/턴 1분 타이머와 락을 유지하는 자동 PITCH가 동작한다.

## 배포

운영 기준 주소는 다음과 같다.

- 프론트: `https://minimal1.github.io/minimal-number-baseball/`
- Worker: `https://number-baseball.<계정-서브도메인>.workers.dev`

### Worker

```bash
cd worker
npx wrangler login
npm run deploy
```

`wrangler.toml`에 `ROOM` Durable Object 바인딩과
`v1`(`Room`), `v2`(`Presence`) `new_sqlite_classes` 마이그레이션이 들어 있다.
`v2`는 이미 운영에 적용된 마이그레이션 기록이라 남겨 두지만, `PRESENCE` 바인딩과
접속자 집계 기능은 제거되어 실제로 사용되지 않는다.
`npm run deploy`가 마이그레이션을 함께 적용하므로 별도 D1/KV 설정은 필요 없다.
`ALLOWED_ORIGIN`은 GitHub Pages Origin인 `https://minimal1.github.io`로 설정되어 있다.
커스텀 도메인을 쓰거나 여러 Origin을 허용하려면 쉼표로 추가한다.

```toml
[vars]
ALLOWED_ORIGIN = "https://minimal1.github.io,https://<custom-domain>"
```

로컬 개발은 `npm run dev`가 `localhost:8000`과 `localhost:8123` Origin을 허용하도록
자동으로 덮어쓴다. 다른 포트를 쓰면 `package.json`의 `dev` 스크립트에 추가한다.

배포가 끝나면 Cloudflare가 출력하는 `https://number-baseball.<계정-서브도메인>.workers.dev`
주소를 확인한다. 이 주소의 `https://`를 `wss://`로 바꾼 값이 프론트의 `WORKER_URL`이다.
실제 연결 확인은 프론트의 방 만들기와 `wss://<worker>/ws?room=...` WebSocket으로 한다.

### GitHub Pages

1. `docs/index.html` 상단의 `WORKER_URL`을 실제 Worker WebSocket 주소로 바꾼다.

```js
const WORKER_URL = "wss://number-baseball.<계정-서브도메인>.workers.dev";
```

2. 저장소 Settings → Pages → Build and deployment → Source를 **GitHub Actions**로 한 번만 설정한다.
3. 변경 사항을 `main` 브랜치에 push한다.
   `.github/workflows/deploy-pages.yml`이 `docs/`를 Pages 아티팩트로 배포한다.
   Pages 설정 전에 push했다면 설정 후 Actions에서 `Deploy Pages`를 다시 실행한다.
4. `https://minimal1.github.io/minimal-number-baseball/`에 접속해 닉네임을 입력하고
   `방 만들기`를 누른 뒤, 대기방의 코드나 링크를 친구에게 보낸다.
   친구는 `게임 참가`에서 코드를 입력하거나, 초대 링크를 열어 미리 채워진 코드로 참가한다.

`WORKER_URL`이 비어 있으면 운영 Pages에서도 자동으로 데모 모드가 열린다.
그래서 실제 대전 배포 전에 반드시 Worker 주소를 먼저 넣는다.

### CI

- `.github/workflows/ci.yml`: push/PR마다 `worker`에서 `npm ci && npm test`를 실행한다.
- `.github/workflows/deploy-pages.yml`: `main`의 `docs/` 변경을 GitHub Pages로 배포한다.
- Worker 배포는 Cloudflare 계정 연동이 필요하므로 로컬의 `npm run deploy`로 수행한다.

## 메시지 프로토콜

접속: `wss://.../ws?room=CODE&d=4&p=2|3|4`

| 방향 | 메시지 |
| --- | --- |
| C→S | `{t:"join",pid,name}` |
| C→S | `{t:"start"}` — 방장만, 대기방의 모든 좌석이 연결됐을 때 게임 시작 |
| C→S | `{t:"secret",num}` |
| C→S | `{t:"target",target}` — 3·4인전에서 공격할 좌석 |
| C→S | `{t:"guess",num,target?,locks?}` — 3·4인전은 `target` 필수, `locks`는 선택 |
| C→S | `{t:"locks",locks}` — 슬롯별 `null` 또는 숫자 문자열 |
| C→S | `{t:"settings",setupMin,turnMin}` — 대기방에서 비밀/공격 시간을 1~5분으로 설정 |
| C→S | `{t:"rematch"}` |
| C→S | `{t:"leave"}` — 방에서 나가고 진행 중이면 기권 |
| C→S | `{t:"ping"}` |
| S→C | `{t:"state",...}` (플레이어별 시점) |
| S→C | `{t:"error",code}` — `full`, `invalid`, `not_your_turn`, `phase`, `already`, `not_host` |
| S→C | `{t:"pong"}` |

`state` 공통 필드: `phase`, `digits`, `capacity`, `isHost`, `setupMin`, `turnMin`, `mySecret`, `myTurn`, `iAmFirst`,
`mine[]`, `feed[]`, `players[]`, `target`, `turnSeat`, `winnerSeat`,
`rematchYou`, `myRematch`, `rematchCount`, `result{winner,oppSecret,reason,leftSeat,leftName}`,
`turnLeftMs` (setup/playing 남은 ms, 연결 끊김/비진행 시 `null`).

- `players[]`: `{seat,name,connected,alive,left,secretSet,isMe,isHost,isTurn,rematch,graceLeftMs}`
- `isHost`: 게임 시작 권한이 있는 방장 여부. 방장이 나가면 남은 플레이어에게 자동 이양된다.
- `setupMin`/`turnMin`: 대기방에서 정한 비밀 선택/공격 제한 시간(분, 1~5)
- `feed[]`: `{by,target,num,s,b,auto?,ko?}` — 좌석 기준 시간순 공격 이력
- `target`: 현재 차례 플레이어가 지목한 좌석. 아직 없으면 `null`
- `turnSeat`: 현재 공격 차례 좌석. 게임 종료 시 `null`
- `winnerSeat`: 우승 좌석. 무승부/진행 중에는 `null`
- `result.reason`: `"forfeit"`(직접 나감) 또는 `"disconnect"`(연결 끊김 기권), 정상 종료면 `null`

1대1 전용: `names{you,opp}`, `oppConnected`, `oppSecretSet`, `oppSolvedFirst`,
`theirs[]`(상대 공격), `rematchOpp`. `result.oppSecret`은 phase가 `over`가 된 뒤에만 채워진다.

3·4인 전용 의미: `names.opp`는 `null`, `oppConnected`/`oppSecretSet`은 `false`,
`theirs[]`는 나를 대상으로 한 공격, `result.oppSecret`은 항상 `null`.
상대의 비밀 숫자는 3·4인전에서 공개하지 않으며, 우승자 좌석만 `winnerSeat`로 공개한다.

서버는 phase가 `over`가 되기 전에는 어떤 상대의 비밀 숫자도 메시지에 담지 않는다.
메시지는 최대 300자, 이름은 12자로 제한한다. 정원을 넘는 접속자는 `full`을 받고 연결이 닫힌다.

## Hibernation과 무료 한도

- `Room`은 `state.acceptWebSocket()`으로 연결을 받고 `webSocketMessage`·
  `webSocketClose`·`webSocketError`에서만 깨어난다.
- 방 상태와 플레이어 목록은 DO storage에 저장하고, 재기동 시 WebSocket attachment와
  storage를 함께 복원한다.
- 턴 마감과 재접속 유예는 `setTimeout`이 아니라 DO alarm 하나로 관리한다.
  알람이 없고 WebSocket 이벤트도 없으면 방은 잠들어 실행 시간이 쌓이지 않는다.
- 클라이언트 핑은 30초 간격이다. 예전 1.5초 핑과 30초 접속자 집계 알람이
  DO를 계속 깨우던 문제를 없앴다.
- 접속자 수 집계용 `Presence` Durable Object와 `/stats`·`/presence` 엔드포인트는 제거했다.
- 배포 직후 이미 진행 중이던 예전 메모리 기반 방은 한 번 초기화될 수 있다.

## 재접속

- 같은 `pid`로 다시 `join`하면 기존 연결을 교체하고 좌석·비밀·기록을 유지한다.
- 클라이언트는 끊김 감지 시 1.5초 후 재접속하고, 30초 핑/퐁 워치독으로 반쯤 끊긴 소켓도 복구한다.
- 재접속 직후 첫 state는 애니메이션 없이 동기화만 한다.
- 3·4인전에서 탈락자가 끊겨도 경기 타이머는 멈추지 않는다. 진행 중인 생존자가 끊기면 멈춘다.
- 서버는 연결이 끊긴 플레이어를 15초 동안 유예한다. 유예가 끝나면 진행 중인 경기는 기권,
  대기/비밀 선택 중이면 좌석을 비우고 대기방으로 돌아간다.
- 프론트는 상대의 유예 남은 시간을 `n초 후 기권` 배너로 보여주고, 내 연결이 끊기면
  자동 재접속 배너와 `나가기` 버튼을 보여준다.

## 테스트

```bash
cd worker
npm test
```

`node:test` 기반 58개 테스트가 1대1/3·4인 판정, 방장 시작, 지목과 즉시 탈락, 최후 생존자,
마지막 기회/무승부, 재대결 초기화, 시점별 state, 상대 비밀 비노출,
1~5분 비밀 선택/턴 타이머와 락 유지 자동 투구, 3인실·4인실 정원 초과,
나가기/끊김 기권과 재접속 유예 취소, Hibernation 재기동 후 상태·소켓 복원,
alarm 기반 자동 투구와 알람 재예약을 검사한다.

## 참고

- `Room`은 판 상태를 DO storage에 저장하므로 Hibernation 재기동 후에도 좌석·비밀·기록과
  남은 타이머를 복원한다. 단, DO 자체가 삭제되거나 저장소를 초기화하면 판도 사라진다.
- 효과음은 WebAudio로 즉석 합성하며 파일을 쓰지 않는다. 우하단 `♪` 버튼으로 음소거할 수 있다.
