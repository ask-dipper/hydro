package workspace

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/model"
)

// ModelSource maps a declared list to a single table in a calculation.
type ModelSource struct {
	Input        `yaml:",inline"`
	Collection   string `yaml:"collection"`
	model.Schema `yaml:",inline"`
}

// Model is a reusable calculation, with a checked result and named inputs.
type Model struct {
	Description string                 `yaml:"description"`
	File        string                 `yaml:"file"`
	Inputs      map[string]ModelSource `yaml:"inputs"`
	Output      model.Schema           `yaml:"output"`
}

// Model reads a definition and its SQL without opening any data source.
func (w Workspace) Model(name string) (Model, model.Program, error) {
	var def Model
	var program model.Program
	if !validName.MatchString(name) {
		return def, program, errors.New("model names use lowercase letters, numbers and dashes")
	}
	path := filepath.Join("models", name+".yaml")
	if err := w.read(path, &def); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return def, program, fmt.Errorf("no model at %s", path)
		}
		return def, program, err
	}
	if err := required(path, "description", def.Description, "file", def.File); err != nil {
		return def, program, err
	}
	if !filepath.IsLocal(def.File) || filepath.Ext(def.File) != ".sql" {
		return def, program, fmt.Errorf("%s: use a .sql file inside models", path)
	}
	program.Inputs = make(map[string]model.Table, len(def.Inputs))
	for table, src := range def.Inputs {
		if err := src.validate(); err != nil {
			return def, program, fmt.Errorf("%s: input %s: %w", path, table, err)
		}
		if src.Model != "" {
			return def, program, fmt.Errorf("%s: input %s: models cannot yet read other models", path, table)
		}
		if src.Sync != "" {
			if src.Collection != "" {
				return def, program, fmt.Errorf("%s: input %s: the sync chooses the collection", path, table)
			}
		} else if item.Identity(src.Collection) == "" {
			return def, program, fmt.Errorf("%s: input %s needs a collection", path, table)
		}
		program.Inputs[table] = model.Table{Schema: src.Schema}
	}
	root, err := os.OpenRoot(filepath.Join(w.Dir, "models"))
	if err != nil {
		return def, program, err
	}
	defer func() { _ = root.Close() }()
	statement, err := root.ReadFile(def.File)
	if err != nil {
		return def, program, fmt.Errorf("%s: cannot read %s inside models", path, def.File)
	}
	program.SQL = string(statement)
	program.Output = def.Output
	return def, program, nil
}

// ModelNames lists definitions in filename order, without running them.
func (w Workspace) ModelNames() ([]string, error) { return w.names("models") }
