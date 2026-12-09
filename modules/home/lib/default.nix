{ config, lib, ... }:
let
  inherit (lib) mkOption types;
in
{
  options.nixconfig = {
    defaultsData = mkOption {
      type = types.attrsOf (types.attrsOf types.anything);
      default = { };
      description = ''
        Preference keys written as plist data holding JSON, by domain. Some
        apps read prefs with `data(forKey:)`, and `targets.darwin.defaults`
        has no data type.
      '';
    };

    pi.rolePaths = mkOption {
      type = types.listOf types.str;
      default = [ ];
      description = ''
        Folders of role definitions for Pi's roles extension (pi --role <name>), which
        program modules contribute. The pi module puts them in the roles.paths setting.
      '';
    };

    pi.extensions = mkOption {
      type = types.attrsOf types.path;
      default = { };
      description = ''
        Pi extensions that program modules contribute, by deployed name (a folder with an
        index.ts). The pi module deploys them beside its own, in the same manifest: after the
        wrappers of compact-tools, then by name.
      '';
    };

    claudeMcpServers = mkOption {
      type = types.attrsOf types.anything;
      default = { };
      description = ''
        MCP servers that program modules contribute. Despite the name, only
        the pi module uses them now, merged into ~/.pi/agent/mcp.json.
      '';
    };

    sync = mkOption {
      default = { };
      description = ''
        What scripts/config-drift.py compares against the live machine. It only
        describes the config; each module still installs its own files.
      '';
      type = types.attrsOf (types.submodule {
        options = {
          method = mkOption {
            type = types.enum [ "copy" "json-merge" "toml-merge" "defaults" "dir-list" ];
            description = ''
              copy: the live file should equal `managed` (a file).
              json-merge, toml-merge: every key in `managed` (a value) should
              match the live file; other live keys are reported as unmanaged.
              defaults: `live` is a domain, compared with the module's
              `targets.darwin.defaults` and `nixconfig.defaultsData` entries.
              dir-list: the folders in `live` (a directory) should be the names
              set to true under `managed.key` in `managed.file` (JSON or JSONC).
            '';
          };
          live = mkOption {
            type = types.str;
            description = "Live file path (`~` allowed) or defaults domain.";
          };
          managed = mkOption {
            type = types.nullOr types.anything;
            default = null;
          };
          repo = mkOption {
            type = types.str;
            description = "Repo file to edit when the live side changed.";
          };
          ignore = mkOption {
            type = types.listOf types.str;
            default = [ ];
            description = "Regexes for unmanaged keys (or dir-list folders) that are app state, not settings.";
          };
        };
      });
    };
  };

  # A sandboxed app's domain lives in its container, which macOS only opens to a terminal
  # allowed to access other apps' data. Without that, warn and go on rather than fail the
  # whole activation for one app's setting.
  config.home.activation.writeDefaultsData = lib.hm.dag.entryAfter [ "setDarwinDefaults" ] (
    lib.concatStrings (lib.flatten (lib.mapAttrsToList (domain: keys:
      lib.mapAttrsToList (key: value: ''
        run /usr/bin/defaults write ${lib.escapeShellArg domain} ${lib.escapeShellArg key} -data \
          "$(printf '%s' ${lib.escapeShellArg (builtins.toJSON value)} | /usr/bin/xxd -p | tr -d '\n')" \
          || warnEcho ${lib.escapeShellArg "Skipped ${domain} ${key}: macOS denied access to the app's data. Allow the terminal running rebuild under System Settings > Privacy & Security > App Management (or Full Disk Access), then rebuild."}
      '') keys
    ) config.nixconfig.defaultsData))
  );
}
