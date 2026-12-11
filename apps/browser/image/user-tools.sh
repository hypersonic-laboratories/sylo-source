# The terminal's login shell (/etc/profile.d): the programs the box's user installed (pip, npm -g, a release in ~/.local/bin) are found by
# their names, after the system's own. An order of convenience, not a boundary: the user's own shell files can change it.
case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) PATH="$PATH:$HOME/.local/bin" ;;
esac
export PATH
