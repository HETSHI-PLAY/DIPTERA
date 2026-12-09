package migrations

import "embed"

// FS embeds all SQL migration files in lexical execution order.
//
//go:embed *.sql
var FS embed.FS
