// @sendai/core — 在線位置の計算まわり。API（サーバ）と Web（静的版のブラウザ）で共用する。
//
// このアプリの位置はリアルタイム入力に依存しない純関数なので、
// サーバでもブラウザでも同じコードで同じ結果が出る。配信方式を変えても計算は1つ。
export * from './geo'
export * from './tripPosition'
export * from './serviceCalendar'
