# 숫자야구 1대1 — BALATRO EDITION

친구와 원격으로 즐기는 1대1 숫자야구. 프론트는 GitHub Pages에 올리는 단일 HTML 파일이고,
방 관리와 판정은 Cloudflare Workers(Durable Objects + WebSocket)가 전담한다.
UI와 연출은 Balatro 스타일(픽셀 카드, 도트 패널, 카드 쾅/결과 텍스트/찢기/색종이 연출, WebAudio 합성음)로 만들었다.
전투 기록은 중앙의 큰 `나의 공격` 패널과 왼쪽의 작은 `상대 공격` 패널로 완전히 분리해 보여준다.
공격 제출은 `PITCH!` 버튼으로, 상대 공격은 `INCOMING!` 경고와 피격 연출로 구분한다.
추측 슬롯 위의 자물쇠를 누르면 그 숫자를 고정해 다음 투구에도 같은 자리에 남길 수 있다.
턴 제한은 서버가 관리하는 60초이며, 마지막 10초는 빨갛게 경고한다. 시간을 넘기면 고정한 자리는 유지한 채
나머지 칸만 랜덤으로 채운 자동 PITCH가 나간다.
비밀 숫자를 고르는 단계에도 60초 제한이 있으며, 시간을 넘기면 아직 정하지 않은 비밀 숫자를 서버가
랜덤으로 정하고 바로 대전을 시작한다.

## 구성

```
baseball/
  docs/index.html        프론트 전체 (단일 파일, 빌드 없음)
  worker/
    src/game.js          순수 게임 로직 (서버·테스트 공용)
    src/index.js         Worker 진입점 + Durable Object `Room`
    test/game.test.js    node:test 테스트
    wrangler.toml        DO 바인딩 ROOM, new_sqlite_classes 마이그레이션
    package.json         wrangler devDependency
  README.md
```

## 게임 규칙

- 0~9 카드 중 중복 없이 3장 또는 4장을 비밀 숫자로 정한다. 방 생성자가 자릿수를 정하고 `?d=3|4`로 공유된다.
- 숫자와 위치가 같으면 S, 숫자만 같으면 B, 하나도 없으면 OUT.
- 선공은 랜덤. 선공이 먼저 맞히면 후공에게 마지막 한 번의 기회가 주어진다.
  - 후공도 맞히면 무승부, 후공이 먼저 맞히면 즉시 후공 승리.
- 한 판 더(rematch)는 양쪽이 모두 눌러야 새 판이 시작된다.
- 각 턴은 60초. 마지막 10초는 빨간 경고가 뜨고, 시간 초과 시 서버가 랜덤 자동 PITCH를 대신 던진다.
  - 고정(lock)한 숫자와 자리는 자동 PITCH에도 그대로 유지된다.
  - 한쪽 연결이 끊기면 타이머는 멈추고, 둘 다 다시 연결되면 60초부터 재개한다.
- 비밀 숫자 선택도 60초. 시간 초과 시 아직 고르지 않은 쪽의 비밀 숫자를 서버가 랜덤으로 채운다.
  - 두 사람 모두 비밀 숫자를 정하면 남은 선택 시간과 관계없이 바로 대전이 시작된다.
  - 이 단계에서도 한쪽 연결이 끊기면 타이머가 멈춘다.

## 로컬 실행

### 1) Worker

```bash
cd worker
npm install
npm run dev
```

`http://127.0.0.1:8787` 에서 WebSocket 서버가 뜬다. (`/ws?room=CODE&d=4`)

### 2) 프론트

```bash
cd docs
python3 -m http.server 8000
```

브라우저 탭 두 개에서 `http://localhost:8000/?d=4` 를 열면 바로 2인 테스트가 된다.
pid가 sessionStorage에 저장되므로 탭마다 다른 플레이어로 인식된다.
`localhost`/`127.0.0.1`에서는 자동으로 `ws://<host>:8787` 에 접속한다.

## 배포

### Worker

```bash
cd worker
npx wrangler login
npx wrangler deploy
```

운영에서는 `wrangler.toml`의 `ALLOWED_ORIGIN`에 프론트 Origin을 넣는다.
쉼표로 여러 개를 지정할 수 있고, 스킴+호스트 형태로 적는다.

```toml
[vars]
ALLOWED_ORIGIN = "https://<username>.github.io"
```

로컬 개발에서는 비워두면 모든 Origin을 허용한다.

### GitHub Pages

1. `docs/index.html` 상단의 상수를 실제 Worker 주소로 바꾼다.

```js
const WORKER_URL = "wss://<worker-name>.<subdomain>.workers.dev";
```

2. 저장소 Settings → Pages에서 Branch `main`, Folder `/docs` 를 선택한다.
3. 배포된 페이지에 접속해 방 코드가 담긴 URL을 친구에게 보낸다.

## 데모 모드

- `?demo=1` 로 열면 서버 없이 CPU와 대전하며 UI/연출을 확인할 수 있다.
- `WORKER_URL`이 비어 있고 localhost가 아닌 경우에도 자동으로 데모 모드로 동작한다.
- 데모에서는 상단 자릿수 배지에 `· DEMO`가 표시된다.
- 데모에서도 비밀 선택/턴 60초 타이머와 락을 유지하는 자동 PITCH가 동작한다.

## 메시지 프로토콜

접속: `wss://.../ws?room=CODE&d=4`

| 방향 | 메시지 |
| --- | --- |
| C→S | `{t:"join",pid,name}` |
| C→S | `{t:"secret",num}` |
| C→S | `{t:"guess",num,locks?}` — `locks`는 선택 |
| C→S | `{t:"locks",locks}` — 슬롯별 `null` 또는 숫자 문자열 |
| C→S | `{t:"rematch"}` |
| C→S | `{t:"ping"}` |
| S→C | `{t:"state",...}` (플레이어별 시점) |
| S→C | `{t:"error",code}` — `full`, `invalid`, `not_your_turn`, `phase`, `already` |
| S→C | `{t:"pong"}` |

`state` 필드: `phase`, `digits`, `names{you,opp}`, `oppConnected`, `mySecret`, `oppSecretSet`,
`myTurn`, `iAmFirst`, `oppSolvedFirst`, `mine[]`, `theirs[]`, `rematchYou`, `rematchOpp`,
`result{winner,oppSecret}`, `turnLeftMs` (setup/playing 남은 ms, 연결 끊김/비진행 시 `null`).

서버는 phase가 `over`가 되기 전에는 상대 비밀 숫자를 어떤 메시지에도 담지 않는다.
메시지는 최대 300자, 이름은 12자로 제한한다.

## 재접속

- 같은 `pid`로 다시 `join`하면 기존 연결을 교체하고 좌석·비밀·기록을 유지한다.
- 클라이언트는 끊김 감지 시 1.5초 후 재접속하고, 핑/퐁 워치독으로 반쯤 끊긴 소켓도 복구한다.
- 재접속 직후 첫 state는 애니메이션 없이 동기화만 한다.

## 테스트

```bash
cd worker
npm test
```

`node:test` 기반 30개 테스트가 판정, 검증, 턴/마지막 기회/무승부/즉시 승리, 재대결 초기화,
시점별 state, 상대 비밀 비노출, 비밀 선택/턴 60초 타이머와 락 유지 자동 투구를 검사한다.

## 참고

- Durable Object 상태는 메모리에 있다. 진행 중 예기치 않은 DO 재시작(배포 등)이 있으면 판이 초기화될 수 있다.
  같은 탭에서의 재접속은 지원한다.
- 효과음은 WebAudio로 즉석 합성하며 파일을 쓰지 않는다. 우하단 `♪` 버튼으로 음소거할 수 있다.
