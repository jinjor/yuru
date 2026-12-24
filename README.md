# Yuru

AI エージェントにコードを書かせるためのエディタ。
作者自身のニーズに合わせて開発しており、要望などを受け付ける予定はありません。

## 動作環境

- macOS（Apple シリコン）
- Git
- Node.js

## インストール

```sh
curl -fsSL https://raw.githubusercontent.com/jinjor/yuru/main/install.sh | bash
```

GitHub Actions でビルドした `Yuru.app` を `~/Applications` に、`yuru` コマンドを `~/.yuru/bin` に置く。
Apple の公証を受けていないアプリであることに注意。

更新するには、アプリの `Update Yuru` を押すか、Yuru を終了して次を実行する:

```sh
yuru latest
```

## 使い方

```sh
yuru
```

Yuru にリポジトリを登録するには:

```sh
yuru add /path/to/repo
```

エディタ機能をエージェントに使わせるには:

```sh
/yuru
```

## 免責事項

本ソフトウェアは無保証で提供されます。利用によって生じたいかなる損害についても、作者は一切の責任を負いません。
