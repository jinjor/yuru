// 独自 lint ルールのメタ情報（ここが決まりの正）。
// 実装（check 関数）は checks/common.mjs / checks/src.mjs / checks/scripts.mjs / checks/e2e.mjs に置く。

export const lintRules = [
  // 共通（src / scripts）
  {
    id: "sibling-directory-cycles",
    targets: ["src", "scripts"],
    rule: "同じ親ディレクトリにある兄弟ディレクトリどうしの依存は循環しない。型だけの import や文字列リテラルの動的 import も依存に数える。",
    reason:
      "兄弟ディレクトリどうしが循環依存すると、片方を理解・変更するのにもう片方も必要になり、ディレクトリ単位の境界が崩れる。",
    fix: "依存が一方向になるように処理や型を移すか、共通の依存先を切り出す。",
  },
  {
    id: "no-in-operator",
    targets: ["src", "scripts"],
    rule: '`"x" in y` 演算子を使わない。union は kind や ok のような区別用の値で見分け、外部の値はプロパティを読んで値そのものを確かめる。',
    reason:
      "`in` 演算子はプロトタイプ上のプロパティにも反応し、型や契約の意図がコードから読み取りにくくなる。",
    fix: "union に判別用のプロパティを持たせてその値で分岐するか、対象プロパティの値そのものを確かめる形に書き換える。",
  },

  // src
  {
    id: "process-boundary",
    targets: ["src"],
    rule: "main・renderer・preload・mobile は互いを import しない。共有できるのは shared だけ。",
    reason:
      "動くプロセスが違う。renderer に Node のコードが混ざると、bundle が壊れるか、安全のための隔離が崩れる。",
    fix: "両方で要る型や契約は shared に置く。処理は、それを動かすプロセスの側に置く。",
  },
  {
    id: "shared-isolation",
    targets: ["src"],
    rule: "shared は shared とスキーマのライブラリ（typebox）以外を import しない。node:*・electron・react などのモジュールも不可。",
    reason:
      "shared は main と renderer の両方から import される。片側にしか無いものに依存できない。",
    fix: "片側でしか使わないものは、使う側のプロセスに置く。",
  },
  {
    id: "shared-no-functions",
    targets: ["src"],
    rule: "shared には関数（とクラス）を書かない。置けるのは、プロセス間で渡す値の型と定数だけ。",
    reason:
      "main と renderer が同じ関数を使いたくなるのは、本来どちらかの責務の判断が両側に散らばっている合図。shared に置くと、その分散を固定してしまう。",
    fix: "判断をどちらかのプロセスに寄せ、もう一方には結果を渡す。入力の形の規則なら、スキーマとして契約に書く。",
  },
  {
    id: "shared-no-optional-args-or-undefined",
    targets: ["src"],
    rule: "shared の契約スキーマ（args・params）では引数の省略（Type.Optional・minItems・タプルの省略要素）を使わず、shared 全体で undefined（Type.Undefined・undefined 型）も使わない。値が無いときは null に揃える。",
    reason:
      "IPC や Live の引数は配列として JSON を通るため、undefined は配列内で null に変わり、省略可能な引数は TypeBox の minItems と境界の変換を増やす。引数の欠損を null に揃えて省略を無くす。DTO の optional プロパティ（?:）は JSON でキーが省略される形と一致するため許す。",
    fix: "省略可能な引数は Type.Union([..., Type.Null()]) の必須引数に変えて呼び出し側で明示的に null を渡す。型の undefined は | null か optional プロパティ（?:）に変える。",
  },
  {
    id: "web-shared-boundary",
    targets: ["src"],
    rule: "mobile が shared から import できるのは shared/web だけ。shared/web も shared のほかのファイルを import しない。renderer・preload は shared/web を import しない。",
    reason:
      "shared 直下は Electron の IPC 契約、shared/web は Web（HTTP）の契約で通信経路が違う。混ぜるとブラウザ側が Electron IPC 契約に依存し、renderer 側も Web API 契約に直接結び付いてしまう。",
    fix: "Web（HTTP）の契約は shared/web/<service>.ts に置き、mobile からはそれだけを使う。IPC 側でも必要な型は shared/<service>.ts から型として再公開する。",
  },
  {
    id: "shared-files",
    targets: ["src"],
    rule: "shared のファイルは、契約を持つ service の名前にする (IPC 契約は shared/worktree-files.ts、Web 契約は shared/web/mobile-terminals.ts など)。どの service のものでもないファイルは SHARED_COMMON_FILES に書く。",
    reason:
      "契約の置き場所を service の名前から決められるようにする。service と関係のない名前のファイルがあると、契約を探すことになる。",
    fix: "その契約を持つ service の名前のファイルに移す。どの service のものでもないなら、scripts/quality/lint/checks/src.mjs の SHARED_COMMON_FILES に足す。",
  },
  {
    id: "ipc-names",
    targets: ["src"],
    rule: "shared/<service>.ts に書く IPC 名は、service の名前を camelCase にして : を付けたもので始める (worktree-files なら worktreeFiles:read)。",
    reason: "IPC 名から、その処理を持つ service と契約のファイルが分かるようにする。",
    fix: "IPC 名の前半を service の名前にそろえるか、契約をその IPC 名の service のファイルに移す。",
  },
  {
    id: "protocol-schemes",
    targets: ["src"],
    rule: "handleProtocol で応答する scheme は、それを持つ service の中で登録し、名前を yuru-<service>- で始める (preview の HTML なら yuru-preview-html)。",
    reason:
      "Electron は 1 つの scheme に応答を 1 つしか登録できない。名前に service を入れて service 同士でぶつからないようにし、URL から持ち主の service が分かるようにする。",
    fix: "scheme を yuru-<service>- で始まる文字列の const にして、その scheme を持つ service の中で handleProtocol に渡す。",
  },
  {
    id: "generic-preload",
    targets: ["src"],
    rule: "preload は IPC 名を持たない。ipcRenderer には、受け取った名前をそのまま渡す。",
    reason:
      "IPC 名を足すたびに preload を書き換えなくて済むようにする。名前と型は shared/ipc.ts の契約だけが持つ。",
    fix: "invoke・send・event の IPC 名は shared/ipc.ts の契約に足し、preload の汎用の橋（invoke・send・on）を通す。",
  },
  {
    id: "renderer-ipc-entry",
    targets: ["src"],
    rule: "renderer で preload の橋（window.yuru）に触れるのは renderer/lib/ipc.ts だけ。",
    reason: "main とのやりとりの入口を 1 つにし、呼び方と結果の扱いをそろえる。",
    fix: "renderer/lib/ipc.ts の invoke・send・subscribe を使う。",
  },
  {
    id: "service-entry",
    targets: ["src"],
    rule: "main/services/<service> の外からは、その service の index.ts だけを import する。index.ts が出すプロセスの外からの入口（名前が Handlers か Channels で終わるもの）は、組み立て役の main/index.ts だけが import する。",
    reason:
      "service の中身は自由に変えられるようにする。ほかの service に使わせるクラスと、プロセスの外からの入口を分け、service 同士を IPC の型でつながない。",
    fix: "使いたいものを、その service の index.ts から export して使う。ほかの service の入口ではなく、入口が呼んでいるクラスのメソッドを使う。",
  },
  {
    id: "service-exports",
    targets: ["src"],
    rule: "main/services/<service>/index.ts が export する値は、クラスと定数、プロセスの外からの入口（名前が Handlers か Channels で終わる関数）だけ。型は自由。",
    reason:
      "ほかの service を使うには、そのクラスのインスタンスをコンストラクタで受け取るしかなくなる。コンストラクタを見れば、その service が依存する service が全部わかる。",
    fix: "公開していた関数は、その service のクラスのメソッドにする（中身は今の関数を呼ぶだけでよい）。使う側はインスタンスをコンストラクタで受け取る。",
  },
  {
    id: "service-class",
    targets: ["src"],
    rule: "main/services/<service>/index.ts が export するクラスは、service の名前のクラス 1 つだけ (worktree-files なら WorktreeFiles)。大文字・小文字と - は問わない。",
    reason:
      "service の外から見えるのを、その service のクラスだけにする。クラスがいくつも出ていると、どれが service の入口で、どれが中身なのかが分からない。",
    fix: "ほかのクラスは service の中に閉じ、service のクラスのメソッドを通して使わせる。独立したものなら、別の service にする。名前が違うだけなら、クラスか service の名前をそろえる。",
  },
  {
    id: "service-method-names",
    targets: ["src"],
    rule: "service のクラス (main/services/<service>/index.ts が export するクラス) の公開メソッドの名前を 1 語にしない (list、get、start など)。",
    reason:
      "service のクラスは、広い範囲の複雑な処理を受け持つ。1 語の名前では何をどうするのかが分からず、呼び出しを読むたびに中身まで読むことになる。",
    fix: "何をどうするのかを名前で説明する (listWorktreeBookmarks、startYuruUpdate など)。",
  },
  {
    id: "service-construction",
    targets: ["src"],
    rule: "service のクラス (main/services/<service>/index.ts が export するクラス) を作るのは、組み立て役の main/index.ts だけ。",
    reason:
      "service のインスタンスを 1 つにし、どの service がどの service を使うかを組み立て役だけで決める。ほかの場所で作ると、同じ service が 2 つできたり、依存が組み立て役から見えなくなったりする。",
    fix: "main/index.ts で作り、使う service のコンストラクタに渡す。",
  },
  {
    id: "service-dependencies",
    targets: ["src"],
    rule: "ほかの service のクラス（main/services/<service>/index.ts が export するクラス）を import できるのは、組み立て役の main/index.ts と各 service の本体のファイル（main/services/<service>/<service>.ts）だけ。",
    reason:
      "service の内部のクラス・関数は、その service のドメインの処理に集中させる。ほかの service を使うと、service 同士の組み合わせというサービス層の都合が内部に入り込み、ドメインの処理だけを読んだり変えたりできなくなる。",
    fix: "内部のクラス・関数が、ほかの service を使わないようにする。内部のクラスがサービス層の仕事をしているなら、そのクラスを service として独立させることも考える。多数のコールバックを受け取る形に書き直せば表面上 lint エラーを回避できるが、それではサービス層との密結合は解消しないため、責務の分離を意識して適切な設計を考えること。",
  },
  {
    id: "app-error-imports",
    targets: ["src"],
    rule: "AppError（エラーログに記録する 1 件）を import できるのは、組み立て役の main/index.ts と各 service の本体のファイル（main/services/<service>/<service>.ts）だけ。errors service の中は除く。",
    reason:
      "失敗を利用者にどう見せるかは、利用者に近い層が決める。service の内部のファイルやクラスが AppError を作ると、アプリでの扱いが奥の層に漏れ出し、奥の層がアプリの都合に縛られる。",
    fix: "内部のクラス・関数が AppError を使わないようにする。エラーを受け取る側がどう処理するかを意識せず、そのクラス自身の責務としてどのようなエラーを返すべきかを考えること。独自のエラー型を定義しても良いし、一般的なエラーであればそのまま投げても構わない。",
  },
  {
    id: "entry-own-service",
    targets: ["src"],
    rule: "service の handlers.ts と channels.ts は、その service の中と shared、購読の型（main/infra/live.ts）だけを import する。ほかの service、main のほかの場所、モジュールは不可。",
    reason:
      "handler と channel は、IPC の名前を、その service のインスタンスの操作に読み替えるだけにする。ほかの service を使うことは、service の中で決める。",
    fix: "要るものはその service のインスタンスに持たせ（ほかの service ならコンストラクタで受け取る）、handler と channel はインスタンスを呼ぶだけにする。",
  },
  {
    id: "agent-encapsulation",
    targets: ["src"],
    rule: "個別の agent のフォルダ（main/services/agents/claude など）は、ほかの agent のフォルダから import しない。",
    reason:
      "agent CLI ごとの知識は、その agent のフォルダに閉じ込める。直す場所を 1 つにするため。",
    fix: "agent どうしで共有するものは main/services/agents の直下に置く。",
  },
  {
    id: "infra-isolation",
    targets: ["src"],
    rule: "main/infra と renderer/lib は、同じプロセスのほかのディレクトリと、service 固有の shared ファイル（SHARED_COMMON_FILES 以外）を import しない。",
    reason:
      "main/infra と renderer/lib は Yuru を知らない部分。Yuru の判断や個別 service の型が紛れると、汎用の層にアプリの都合が漏れ出す。",
    fix: "汎用の処理だけを main/infra・renderer/lib に置く。service 固有の型や Yuru の用語が出てくる処理は、それを呼ぶ側（services や画面フォルダ）に置くか、汎用な型に変換して渡す。",
  },
  {
    id: "renderer-directories",
    targets: ["src"],
    rule: "renderer 直下のフォルダは lib と components だけ。renderer/components 配下のディレクトリはすべて先頭が大文字のコンポーネント名にし、入れ子は公開コンポーネント直下の 1 段（プライベートコンポーネント）までとする。各コンポーネントディレクトリに置ける .tsx ファイルはディレクトリと同名の 1 つだけ。",
    reason:
      "汎用部品は renderer/lib、画面の部品は 1 ディレクトリ 1 コンポーネントに揃え、プライベートコンポーネントの入れ子を 1 段に抑えることで、構造の深さや置き方が人によってぶれないようにする。",
    fix: "汎用部品は renderer/lib に置く。画面の部品は公開コンポーネントを renderer/components/<Component> に、その内部だけで使うプライベートコンポーネントは直下の <Component>/<Private> にそれぞれ 1 コンポーネントずつ分ける。プライベートコンポーネントの子もさらにネストせず同じ公開コンポーネント直下に並べるか、公開コンポーネントへ昇格させる。",
  },
  {
    id: "component-entry",
    targets: ["src"],
    rule: "renderer/components 配下の各コンポーネントディレクトリの外からは、そのディレクトリの index.ts だけを import する（値・型とも）。プライベートコンポーネントは親の公開コンポーネントの中からのみ index.ts 経由で import でき、外からは import できない。",
    reason:
      "コンポーネントの内部構造は自由に変えられるようにし、外から使う入口を index.ts に 1 つに揃える。プライベートコンポーネントも親の公開コンポーネントの内部に閉じる。",
    fix: "使いたいコンポーネントや型は、そのディレクトリの index.ts から export して使う。親の公開コンポーネントの外からプライベートコンポーネントを使いたい場合は、公開コンポーネントとして renderer/components 直下へ独立させる。",
  },
  {
    id: "component-exports",
    targets: ["src"],
    rule: "renderer/components 配下の各コンポーネントディレクトリには index.ts を置き、index.ts および .tsx ファイルから export する値（型を除く）はディレクトリと同じ名前のコンポーネント 1 つだけにする。型は自由。",
    reason:
      "1 ディレクトリ・1 ファイルあたりの公開コンポーネントを 1 つだけに絞ることで、別の部品や関数が紛れ込んで責務が曖昧になるのを防ぐ。",
    fix: "ディレクトリに index.ts を置いて代表コンポーネントだけを export する。2 つ以上のコンポーネントを export したい場合は別のコンポーネントディレクトリに分ける。型以外の補助関数は、呼び出し側に移すか汎用化して renderer/lib に置く。",
  },
  {
    id: "hooks-in-lib",
    targets: ["src"],
    rule: "renderer で export するフック（use で始まる関数）は renderer/lib にだけ定義する。",
    reason:
      "ほかのファイルから使える機能ごとのフックは、取得・購読・状態の持ち方を機能ごとに作り直し、コンポーネントの間で持ち回る入口になる。値の取得は useLive、状態はコンポーネントの中に置けば足りる。1 つのファイルの中で、そこのコンポーネントのために切り出すのは構わない。",
    fix: "main の値は useLive で購読する。コンポーネントの状態はコンポーネントの中に書くか、同じファイルの中で export せずに切り出す。Yuru の用語が出てこない汎用のフックなら renderer/lib に置く。",
  },
  {
    id: "context-in-lib",
    targets: ["src"],
    rule: "renderer で React の createContext を使うのは renderer/lib だけ。",
    reason:
      "機能フォルダで Context を生やすと暗黙のグローバル状態が広がり、コンポーネントの依存が見えにくくなる。",
    fix: "props で渡すか、Yuru の用語が出てこない汎用 UI の仕組みなら renderer/lib に置く。",
  },
  {
    id: "live-subscription-entry",
    targets: ["src"],
    rule: "renderer/lib/ipc.ts の watch は renderer/lib/useLive.ts からだけ import し、live:* チャンネルの直接呼び出しは renderer/lib/ipc.ts の中に閉じる。",
    reason:
      "購読の開始・停止や loading の扱い、参照の安定性を ipc.ts と useLive.ts に閉じ、画面側で購読ロジックが散らばったり watch を迂回されたりするのを防ぐ。",
    fix: "renderer/lib/useLive.ts の useLive または useLiveWhile を使って購読する。新しい購読パターンが必要なら useLive.ts に追加する。",
  },
  {
    id: "hooks-stable-return",
    targets: ["src"],
    rule: "renderer のカスタムフック（use で始まる関数）は、描画のたびに新しいオブジェクト・配列・関数を直接返さない。",
    reason:
      "カスタムフックが毎回新しい参照を返すと、呼び出し側が返り値を useEffect や useMemo の deps に入れたときに毎描画で再実行され、無限ループや不要な再購読の原因になる。",
    fix: "useMemo や useCallback で参照を安定させるか、モジュール直下の定数や state をそのまま返す。",
  },
  {
    id: "no-default-export",
    targets: ["src"],
    rule: "export default を書かない。名前を付けて export する。",
    reason:
      "default export は、import する側が好きな名前を付けられるので、同じものが場所によって違う名前で呼ばれる。",
    fix: "export function Foo のように名前を付けて export し、import する側も同じ名前で import する。",
  },
  {
    id: "no-lazy",
    targets: ["src"],
    rule: "React の lazy を使わない。",
    reason:
      "Electron の画面のコードはローカルのディスクから読み込むので、遅延して読み込んでも、起動時に減るのはコードを解釈する時間くらいでほとんど変わらない。その代わりに、読み込み中の表示 (Suspense) と default export が要る。",
    fix: "コンポーネントを普通に import する。",
  },
  {
    id: "runtime-modules",
    targets: ["src"],
    rule: "electron を import できるのは main/index.ts・main/infra/electron・preload だけ。child_process は main/infra/exec.ts、node-pty は main/infra/terminal/pty-terminal.ts、@vscode/ripgrep は main/infra/ripgrep.ts だけ。",
    reason:
      "Electron・外部プロセス・ネイティブモジュール・外部バイナリの扱いを入口と infra の包みに集め、Yuru の service のコードから切り離す。子プロセスや PTY を決まった入口からだけ起動すれば、アプリの終了時に残さず止められる。",
    fix: "Electron の API は main/infra/electron、外部コマンドは main/infra/exec.ts、PTY は main/infra/terminal/pty-terminal.ts、ripgrep は main/infra/ripgrep.ts の関数を通して使う。",
  },
  {
    id: "library-boundaries",
    targets: ["src"],
    rule: "Node 標準・汎用基盤（react・react-dom・lucide-react・typebox）・runtime-modules の対象以外の外部パッケージは、すべて LIBRARY_BOUNDARIES に担当フォルダを登録し、そのフォルダの中だけで import する。",
    reason:
      "用途が限られる外部ライブラリへの依存が複数の機能フォルダに散らばると、API の知識や置き換え・保守のコストが画面やサービス全体へ広がる。未登録のパッケージを禁止しておくことで、新しくライブラリを入れたときに境界を決めずに散らばるのも防ぐ。",
    fix: "すでに担当フォルダがあるライブラリは、そのフォルダの公開コンポーネント・関数を通して使う。新しく導入した外部パッケージなら、用途が限られる場合は scripts/quality/lint/checks/src.mjs の LIBRARY_BOUNDARIES に担当フォルダを登録し、アプリ全体で使う汎用基盤なら CORE_EXTERNAL_PACKAGES に追加する。",
  },
  {
    id: "agent-name-branching",
    targets: ["src"],
    rule: 'agent の名前（"claude" など、main/services/agents の下のフォルダの名前）で分岐するのは main/services/agents の中だけ。',
    reason:
      "agent ごとの違いが agents の外に漏れると、agent を足したり直したりするときに探す場所が増える。",
    fix: "agent ごとに違うものは Agent の定義に持たせ、agents の外ではそれを使う。",
  },
  {
    id: "service-cycles",
    targets: ["src"],
    rule: "service どうしの依存は循環しない。service A が B に依存するとは、A のファイル (main/services/A/・shared/A.ts・shared/web/A.ts) が B のファイルを import すること。型だけの import も数える。",
    reason:
      "service どうしが互いを知ると、片方を読むのにもう片方も読むことになる。依存は一方向にそろえる。",
    fix: "相手を知る処理を、相手に依存している側の service に移す。依存されている側から知らせたいことは、相手が登録する口 (Worktrees.addRemovalListener など) を用意して、相手に登録してもらう。",
  },
  {
    id: "class-files",
    targets: ["src"],
    rule: "service の外で作る service のクラスは、そのクラスの名前のファイルに置く (GitHubStatus なら github-status.ts)。大文字・小文字と - は問わない。",
    reason:
      "service のディレクトリはドメインを、その中のクラスはドメインの中の状態を表す。クラスの名前からファイルが分かれば、探さずに済む。",
    fix: "クラスをその名前のファイルに移すか、ファイルの名前をクラスに合わせる。",
  },
  {
    id: "function-names",
    targets: ["src"],
    rule: "関数・メソッドの名前を Of・For で終えず、to・from で始めない (pullRequestOf、contentTypeFor、toAppError、fromPrompt など)。",
    reason:
      "「〜の X」や「〜へ / 〜から」だけの名前は、何をする関数かを言っていない。呼び出しを読むたびに、引数や中身まで読んで意味を補うことになる。",
    fix: "何をするかを動詞で始める (getPullRequest、getContentType、formatAppError、parsePrompt など)。",
  },
  {
    id: "instance-names",
    targets: ["src"],
    rule: "Yuru のクラスのインスタンスを入れる変数・引数・プロパティの名前は、クラス名で終わる。",
    reason:
      "名前がクラスと違うと、読む人は名前からクラスを探し直すことになる。略した名前で得をする人はいない。",
    fix: "名前をクラス名 (先頭は小文字) にする。同じクラスのものが並ぶなら、previousGitHubStatus のように前に文脈を足す。",
  },
  {
    id: "no-unused-exports",
    targets: ["src"],
    rule: "export するのは、src のどこかが import するものだけ。テストからしか import しないものも export しない。",
    reason:
      "export はモジュールが外に約束するもので、使う側があって初めて決まる。使われていない export は、外から使われていると読み手に思わせ、公開面を広げ、要らなくなったものを見つけにくくする。テストのためだけに export すると、テストが中身に縛られ、中身を変えにくくなる。",
    fix: "export を外す。テストは、src が呼ぶ関数を通して確かめる。宣言ごと要らなければ消す。",
  },
  {
    id: "no-unused-public-methods",
    targets: ["src"],
    rule: "クラスのメソッドを公開するのは、src のクラスの外から使うものだけ。テストからしか使わないものも公開しない。外から使っているかは、インスタンスを入れた名前 (クラス名で終わる) のメンバーとして触れているかで見る。",
    reason:
      "公開メソッドはクラスが外に約束するもので、使う側があって初めて決まる。使われていない公開メソッドは、外から使われていると読み手に思わせ、クラスの公開面を広げる。テストのためだけに公開すると、テストが中身に縛られ、中身を変えにくくなる。",
    fix: "private にする。テストは、外から使われているメソッドを通して確かめる。要らなければ消す。",
  },
  {
    id: "no-getters",
    targets: ["src"],
    rule: "getter（get x() { ... }）を書かない。",
    reason:
      "getter はただのプロパティの読み取りに見えるのに、読むたびに処理が走る。読む人は、持っている値なのか、その場で計算した値なのかを見分けられない。",
    fix: "メソッドにして、呼ぶ側で () を付ける。値が変わらないものも同じ書き方にそろえる。",
  },
  {
    id: "no-public-fields",
    targets: ["src"],
    rule: "クラスのフィールドは private にする。外に見せるものはメソッドで返す。",
    reason:
      "外に見せる書き方がフィールドとメソッドの 2 通りあると、読む人は使うたびにどちらかを確かめることになる。公開したフィールドは、外から書き換えられもする。",
    fix: "private にし、外から読むものはメソッドで返す。React のクラスコンポーネントの state のように、基底クラスが形を決めているものは対象外。",
  },
  {
    id: "no-comments",
    targets: ["src"],
    rule: "src 配下のソースファイル・CSS ファイルにコメントを書かない。",
    reason: "コメントは変更に追従できず陳腐化しやすく、曖昧な命名や構造を放置する原因にもなる。",
    fix: "コメントを消す。意図は命名・型・構造で表現し、壊れては困る外部仕様や罠はテストとテスト名で守る。既知の割り切りは docs/wontfix.md に書く。",
  },
  {
    id: "no-japanese",
    targets: ["src"],
    rule: "src 配下のソースファイル・CSS ファイルに日本語（ひらがな・カタカナ・漢字）を書かない。",
    reason:
      "UI の文言やエラーメッセージは英語で統一している。会話が日本語でも、コードや UI に日本語が紛れ込まないようにする。",
    fix: "該当箇所の日本語を英語に書き換える。",
  },
  {
    id: "no-cross-file-data-attribute",
    targets: ["src"],
    rule: "同じ data-* 属性を複数のファイルに跨って使わない。",
    reason: "data-* 属性の文字列は型検査が効かず、ファイルを跨ぐと暗黙の契約になる。",
    fix: "要素の受け渡しは ref や props にするか、data-* 属性の読み書きを 1 つのファイルの中に閉じる。",
  },
  {
    id: "css-layers",
    targets: ["src"],
    rule: "renderer の CSS ファイルは、renderer/base.css の先頭で @layer base, lib, features; を 1 回だけ宣言し、すべての規則を置き場所に応じた @layer ブロックの中に書く（base.css は base、renderer/lib は lib、それ以外は features）。",
    reason:
      "どの CSS がどの順で読み込まれても、土台 → 共通コンポーネント → 機能 の優先順位が崩れないようにする。@layer の外に規則を書くと全レイヤーより強くなり、この順序が壊れる。",
    fix: "ファイル全体を置き場所に応じた @layer ブロックで囲む。レイヤー順の宣言（@layer base, lib, features;）は renderer/base.css の先頭だけに置き、renderer/index.tsx の先頭で import する。",
  },
  {
    id: "css-scoped-selectors",
    targets: ["src"],
    rule: "CSS Modules の @layer 直下のセレクタは、単一のクラス（.foo）にする。要素や子孫はそのクラスの中にネストして書く。::highlight(name) は同じ名前を複数ファイルで定義しない。",
    reason:
      "CSS Modules が閉じ込めるのはクラス名だけで、要素セレクタや :global() はファイルの外に効く。自分のクラスを起点にしてネストすれば、影響範囲を自分のコンポーネントに閉じ込められる。::highlight の名前は CSS Modules でも全体で共有される。",
    fix: "要素や子孫の指定は、そのコンポーネント自身のクラス（.myComponent { ... }）の中にネストする。ほかのライブラリの class は、ネストした中で :global(.name) と書く。",
  },
  {
    id: "css-modules",
    targets: ["src"],
    rule: 'renderer の CSS は renderer/base.css を除いて CSS Modules（*.module.css）にし、import styles from "./X.module.css" で読み込む。class は styles.name で、その CSS に書いたクラスだけを指す。CSS に書いたクラスは、どこかで styles.name として使う。className などに class 名を文字列で書かない。',
    reason:
      "class 名を文字列で書くと、CSS 側の名前と食い違っても型検査でも実行時にも気づけない。CSS Modules と、使う名前と書いた名前の突き合わせで、効いていない class と使われていない CSS を見つけられる。",
    fix: 'CSS を X.module.css に改名し、import styles from "./X.module.css" で読み込んで className={styles.name} と書く。styles[...] や styles そのものの受け渡しはせず、種類ごとの class は Record<種類, string> の表に styles.name を並べて引く。使っていないクラスは CSS から消す。',
  },
  {
    id: "css-root-class",
    targets: ["src"],
    rule: "renderer のコンポーネント（名前が大文字で始まる関数）が返すルートの要素に CSS Modules のクラスを付けるなら、その中にコンポーネント名を camelCase にしたクラス（CodePanel なら styles.codePanel）を含める。",
    reason:
      "コンポーネント名と一番外側のクラス名がずれると、画面の要素からコンポーネントを、コンポーネントから CSS を名前で辿れない。名前の正は画面のラベルで、コンポーネント名をそれに合わせ、クラスはコンポーネント名に合わせる。",
    fix: "ルートの要素のクラスをコンポーネント名に合わせて改名する。そのクラス名を接頭辞にしていた中のクラスも合わせて改名する。",
  },
  {
    id: "css-colocation",
    targets: ["src"],
    rule: "renderer の CSS Modules（X.module.css）は、同じディレクトリにある同名のファイル（X.tsx・X.ts）からだけ import し、どこからも import されない CSS ファイルを残さない。renderer/base.css も同じディレクトリからだけ import する。",
    reason:
      "別ディレクトリや別名のファイルから CSS Modules を共有するとスタイルとコンポーネントの持ち主がずれ、ネスト前提のセレクタが効かなくなる原因にもなる。見た目を共有したいときは CSS ではなくコンポーネントで共有する。",
    fix: "CSS Modules はそれを使うファイルと同じディレクトリ・同じ名前に分けて 1 対 1 で import する。共有したい見た目はコンポーネントに切り出す。不要な CSS ファイルは消す。",
  },

  // scripts
  {
    id: "scripts-categories",
    targets: ["scripts"],
    rule: "scripts 直下にファイルを置かず、登録済みのカテゴリフォルダのいずれかに入れる。",
    reason: "役割の違うスクリプトが scripts 直下に平置きされて混ざるのを防ぐ。",
    fix: "スクリプトの役割に合うカテゴリフォルダへ移す。カテゴリは勝手に追加せず、どのカテゴリにも当てはまらないものが出てきた場合はユーザーに相談する。",
  },
  {
    id: "scripts-category-boundaries",
    targets: ["scripts"],
    rule: "scripts のカテゴリ間では、許可された方向以外の import と scripts の外への相対 import をしない。",
    reason:
      "カテゴリ同士の責務が絡み合うのを防ぎ、同梱されない開発用スクリプトへの依存や循環を防ぐ。",
    fix: "同じカテゴリ内で完結させるか、共通処理が必要なら適切なカテゴリへ移す。",
  },
  {
    id: "yuru-cli-runtime-dependencies",
    targets: ["scripts"],
    rule: "scripts/yuru-cli は Node 標準モジュールと package.json の dependencies 以外のパッケージを import しない。",
    reason:
      "Yuru.app のパッケージ化では devDependencies が除かれるため、それ以外のパッケージに依存すると配布先で動かなくなる。",
    fix: "Node 標準モジュールで書くか、必要なパッケージを package.json の dependencies に移す。",
  },
  {
    id: "yuru-cli-no-japanese",
    targets: ["scripts"],
    rule: "scripts/yuru-cli のコード本体（コメントを除く）に日本語（ひらがな・カタカナ・漢字）を書かない。",
    reason:
      "yuru-cli はユーザーやエージェントに直接出力する本番 CLI であり、出力メッセージやエラー文言は英語で統一している。",
    fix: "該当箇所の日本語を英語に書き換える。",
  },

  // test/e2e
  {
    id: "no-computed-style",
    targets: ["test/e2e"],
    rule: "E2E テストで toHaveCSS や getComputedStyle を使って計算後の CSS の値を確かめない。",
    reason:
      "見た目の値は配色やレイアウトを変えただけで壊れ、状態を見た目でしか表していないことも隠れる。",
    fix: "状態は役割・名前・説明（aria-*）で表し、getByRole や toHaveAccessibleDescription で確かめる。",
  },
  {
    id: "no-role-selector",
    targets: ["test/e2e"],
    rule: "E2E テストで locator() のセレクタにロールを指定しない。",
    reason: "getByRole の決まり（ロールと名前で絞る）を迂回できてしまう。",
    fix: "getByRole でロールと名前を指定して取得し、aria-* の状態は toHaveAttribute などで確かめる。",
  },
];
