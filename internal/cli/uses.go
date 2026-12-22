package cli

import (
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/ask-dipper/dipper/internal/workspace"
)

// uses indexes the links we actually check, not names guessed from text.
// It is populated in memory during validation, never from the state database.
type uses map[string]*fileUses

type fileUses struct {
	definition bool
	optional   bool // an unpublished database need not exist yet
	links      []referenceTo
}

type referenceTo struct {
	path, role  string
	declaration bool // declaring notes does not make every reader use them
}

func definitionPath(folder, name string) string { return folder + "/" + name + ".yaml" }

func (u uses) file(path string) *fileUses {
	path = filepath.Clean(path)
	if u[path] == nil {
		u[path] = &fileUses{}
	}
	return u[path]
}

func (u uses) link(source, destination, role string) {
	f := u.file(source)
	f.links = append(f.links, referenceTo{path: destination, role: role})
}

func (u uses) declares(notes, connection, action string) {
	if notes == "" {
		return
	}
	f := u.file(filepath.Join("notes", notes))
	f.links = append(f.links, referenceTo{path: connection, role: "declares notes for " + action, declaration: true})
}

// Compare file identities rather than spelling: another declared name may
// be a link or differ in case on a case-insensitive volume. Inspect metadata
// only. A second definition is itself a user, with its own downstream links.
func (u uses) includeAliases(dir, path string) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	wanted, err := root.Stat(path)
	if errors.Is(err, fs.ErrNotExist) && (u[path] == nil || u[path].optional) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("cannot verify %q inside this workspace", path)
	}
	var links []referenceTo
	for _, name := range slices.Sorted(maps.Keys(u)) {
		if name == path {
			continue
		}
		other, err := root.Stat(name)
		f := u[name]
		if f.optional && errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return fmt.Errorf("cannot verify %q inside this workspace", name)
		}
		if !os.SameFile(wanted, other) {
			continue
		}
		if f.definition {
			links = append(links, referenceTo{path: name, role: "same file"})
		} else {
			links = append(links, f.links...)
		}
	}
	if len(links) != 0 {
		f := u.file(path)
		f.links = append(f.links, links...)
	}
	return nil
}

func (u uses) input(input workspace.Input, path, role string) {
	switch {
	case input.Reads != "":
		u.link(definitionPath("connections", input.Reads), path, role)
	case input.Query != "":
		u.link(definitionPath("queries", input.Query), path, role)
	case input.Sync != "":
		u.link(definitionPath("syncs", input.Sync), path, role)
	case input.Model != "":
		u.link(definitionPath("models", input.Model), path, role)
	}
}

// Follow each reachable definition once. Keep every incoming link so that
// using two branches of a calculation doesn't hide either dependency.
func (u uses) affected(path string) map[string][]string {
	reasons := map[string][]string{}
	seen := map[string]bool{path: true}
	queue := []string{path}
	for len(queue) > 0 {
		from := queue[0]
		queue = queue[1:]
		for _, link := range u[from].links {
			if link.path == path {
				continue
			}
			why := link.role
			if from != path {
				why += " via " + from
			}
			reasons[link.path] = append(reasons[link.path], why)
			if !link.declaration && !seen[link.path] {
				seen[link.path] = true
				queue = append(queue, link.path)
			}
		}
	}
	return reasons
}

func (e Env) showUses(u uses, path string) error {
	path = filepath.Clean(path)
	if err := u.includeAliases(e.Dir, path); err != nil {
		return err
	}
	if _, ok := u[path]; !ok {
		return fmt.Errorf("no definition or declared file named %q. Use a workspace path such as models/example.yaml. Dipper doesn't inspect script commands", path)
	}
	affected := u.affected(path)
	if len(affected) == 0 {
		e.printf("No other definition uses %s.\n", path)
	} else {
		e.printf("Definitions using %s:\n", path)
		for _, name := range slices.Sorted(maps.Keys(affected)) {
			links := affected[name]
			slices.Sort(links)
			e.printf("  %s: %s\n", name, strings.Join(slices.Compact(links), "; "))
		}
	}
	e.printf("Current definitions only. No scripts ran. Data and access were not checked.\n")
	return nil
}
