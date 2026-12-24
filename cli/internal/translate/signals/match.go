package signals

// Un registro se reconoce por su forma y no por service.name: Codex y Claude Code
// usan varios, según desde dónde se lancen.

// attrIs: el atributo vale exactamente eso.
func attrIs(name, value string) func(Raw) bool {
	return func(r Raw) bool { return r.Attrs[name] == value }
}

// hasAttrs: están todos esos atributos.
func hasAttrs(names ...string) func(Raw) bool {
	return func(r Raw) bool {
		for _, n := range names {
			if _, ok := r.Attrs[n]; !ok {
				return false
			}
		}
		return true
	}
}

// spanIs: el span se llama así.
func spanIs(name string) func(Raw) bool {
	return func(r Raw) bool { return r.Name == name }
}
