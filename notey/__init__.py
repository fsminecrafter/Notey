import os

from flask import Flask


def create_app(test_config=None):
    app = Flask(
        __name__,
        template_folder="../templates",
        static_folder="../static",
    )
    app.config.from_mapping(
        DATA_DIR=os.environ.get(
            "NOTEY_DATA_DIR",
            os.path.join(app.root_path, "..", "data"),
        ),
        MAX_CONTENT_LENGTH=5 * 1024 * 1024,
    )

    if test_config:
        app.config.update(test_config)

    os.makedirs(app.config["DATA_DIR"], exist_ok=True)

    from .routes import bp

    app.register_blueprint(bp)
    return app
