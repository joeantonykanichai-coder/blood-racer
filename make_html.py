import base64, pathlib
root = pathlib.Path(__file__).parent
html = (root / "web/index.html").read_text()
js = (root / "web/game.js").read_text()
models = (root / "web/models.js").read_text()
wasm = base64.b64encode((root / "web/racer.wasm").read_bytes()).decode()
html = html.replace('<script src="models.js"></script>', f'<script>{models}</script>')
html = html.replace('<script src="game.js"></script>',
                    f'<script>window.WASM_B64="{wasm}";</script>\n<script>\n{js}</script>')
(root / "play.html").write_text(html)
