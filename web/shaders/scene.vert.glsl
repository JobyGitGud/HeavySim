#version 300 es
layout(location=0) in vec3 aPosition;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec2 aUv;
layout(location=3) in vec2 aUv1;
layout(location=4) in vec4 aJoints;
layout(location=5) in vec4 aWeights;
layout(std140) uniform Skin {
    mat4 uSkinMats[64];
};
uniform bool uSkinned;
uniform mat4 uModel;
uniform mat4 uViewProj;
uniform vec4 uUvTransform;
uniform vec2 uHeatBounds;
out float vTip;
out vec3 vPosition;
out vec3 vNormal;
out vec2 vUv;
out vec2 vUv1;

void main() {
    mat4 model = uModel;
    if (uSkinned) {
        ivec4 j = ivec4(aJoints);
        model *= uSkinMats[j.x] * aWeights.x + uSkinMats[j.y] * aWeights.y
               + uSkinMats[j.z] * aWeights.z + uSkinMats[j.w] * aWeights.w;
    }
    vec4 position = model * vec4(aPosition, 1.0);
    vPosition = position.xyz;
    vTip = clamp((uHeatBounds.y - aPosition.z) / max(uHeatBounds.y - uHeatBounds.x, 1e-6), 0.0, 1.0);
    vNormal = transpose(inverse(mat3(model))) * aNormal;
    vUv = aUv * uUvTransform.xy + uUvTransform.zw;
    vUv1 = aUv1;
    gl_Position = uViewProj * position;
}
