# Yuru

AI エージェントにコードを書かせるためのエディタ。
作者自身のニーズに合わせて開発しており、要望などを受け付ける予定はありません。

## 動作環境

- macOS
- Git
- Node.js

## インストール

```sh
mkdir -p "$HOME/.yuru" && git clone git@github.com:jinjor/yuru.git "$HOME/.yuru/repo" && "$HOME/.yuru/repo/install.sh"
```

使用者の環境でビルドを行うことに注意。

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
