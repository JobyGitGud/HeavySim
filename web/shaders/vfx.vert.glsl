#version 300 es
layout(location=0) in vec3 aPosition;
layout(location=1) in vec2 aUv;
layout(location=2) in vec4 aColor;
uniform mat4 uViewProj;
out vec2 vUv;
out vec4 vColor;

void main() {
    vUv = aUv * 2.0 - 1.0;
    vColor = aColor;
    gl_Position = uViewProj * vec4(aPosition, 1.0);
}
