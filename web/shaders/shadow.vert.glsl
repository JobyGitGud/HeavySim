#version 300 es
layout(location=0) in vec3 aPosition;
layout(location=4) in vec4 aJoints;
layout(location=5) in vec4 aWeights;
layout(std140) uniform Skin {
    mat4 uSkinMats[64];
};
uniform bool uSkinned;
uniform mat4 uModel;
uniform mat4 uLightViewProj;

void main() {
    mat4 model = uModel;
    if (uSkinned) {
        ivec4 j = ivec4(aJoints);
        model *= uSkinMats[j.x] * aWeights.x + uSkinMats[j.y] * aWeights.y
               + uSkinMats[j.z] * aWeights.z + uSkinMats[j.w] * aWeights.w;
    }
    gl_Position = uLightViewProj * (model * vec4(aPosition, 1.0));
}
