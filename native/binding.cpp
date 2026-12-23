#include <emscripten/bind.h>
#include <algorithm>
#include <cmath>
#include <set>
#include <ragekit/image.h>
#include <ragekit/render/model.h>
#include <ragekit/render/particles.h>

using emscripten::val;
using namespace rk::render;

std::string blend_mode(const ParticleRule& rule) {
    if (!rule.alpha_blend) return "none";
    if (rule.blend_set == 0) return "alpha";
    if (rule.blend_set == 1) return "additive";
    return rule.technique.find("add") != std::string::npos ||
           rule.technique.find("Add") != std::string::npos ? "additive" : "alpha";
}

template<class T> val copy_array(const std::vector<T>& data, const char* type) {
    return val::global(type).new_(val(emscripten::typed_memory_view(data.size(), data.data())));
}

class Player {
    EffectLibrary library;
    std::unique_ptr<EffectInstance> effect;
    std::set<std::string> textures, models;
    std::map<std::string, std::string> drawable_aliases;
    val pending = val::array();

    void texture(const std::string& name, const rk::Texture* source) {
        if (name.empty() || !textures.insert(name).second) return;
        auto asset = val::object();
        asset.set("key", name);
        asset.set("kind", std::string("texture"));
        if (source) {
            auto image = rk::decode_texture(*source);
            // Alpha-only textures supply a mask for the particle tint.
            if (source->format == rk::TextureFormat::A8) {
                for (size_t i = 0; i < image.rgba.size(); i += 4)
                    std::fill_n(image.rgba.begin() + i, 3, uint8_t{255});
            }
            asset.set("alphaMask", source->format == rk::TextureFormat::A8);
            asset.set("width", image.width);
            asset.set("height", image.height);
            asset.set("pixels", copy_array(image.rgba, "Uint8Array"));
        }
        pending.call<void>("push", asset);
    }

    bool model(const std::string& name) {
        auto alias = drawable_aliases.find(name);
        auto drawable = library.drawable(alias == drawable_aliases.end() ? name : alias->second);
        if (!drawable) return false;
        if (!models.insert(name).second) return true;
        TextureDictionaries dictionaries;
        for (auto& dict : library.dictionaries())
            if (dict->textures) dictionaries.emplace_back(dict, &*dict->textures);
        auto model = build_model(drawable, dictionaries);
        auto meshes = val::array();
        for (auto& mesh : model.meshes) {
            if (mesh.shadow_only || mesh.material >= model.materials.size()) continue;
            std::vector<float> positions(mesh.vertex_count * 3), uv(mesh.vertex_count * 2);
            for (auto& attr : mesh.attribs) {
                auto read = [&](auto& out, unsigned count) {
                    for (unsigned i = 0; i < mesh.vertex_count; ++i) {
                        size_t offset = size_t(i) * mesh.stride + attr.offset;
                        if (offset + count * sizeof(float) <= mesh.vertices.size())
                            std::memcpy(out.data() + i * count, mesh.vertices.data() + offset, count * sizeof(float));
                    }
                };
                if (attr.attrib == Attrib::Position && attr.format == AttribFormat::Float3) read(positions, 3);
                if (attr.attrib == Attrib::TexCoord0 && attr.format == AttribFormat::Float2) read(uv, 2);
                if (attr.attrib == Attrib::TexCoord0 && attr.format == AttribFormat::Half2) {
                    for (unsigned i = 0; i < mesh.vertex_count; ++i) {
                        size_t offset = size_t(i) * mesh.stride + attr.offset;
                        if (offset + 4 > mesh.vertices.size()) break;
                        uint16_t pair[2];
                        std::memcpy(pair, mesh.vertices.data() + offset, 4);
                        uv[i * 2] = rk::half_to_float(pair[0]);
                        uv[i * 2 + 1] = rk::half_to_float(pair[1]);
                    }
                }
            }
            auto item = val::object();
            auto& slot = model.materials[mesh.material].texture(TextureRole::Diffuse);
            std::string key = slot.name.empty() ? "" : name + "/" + slot.name;
            const rk::Texture* source = nullptr;
            if (drawable->shader_group && drawable->shader_group->textures)
                source = drawable->shader_group->textures->find(slot.hash);
            if (!source && slot.used()) source = library.texture(slot.name);
            texture(key, source);
            item.set("texture", key);
            item.set("positions", copy_array(positions, "Float32Array"));
            item.set("uv", copy_array(uv, "Float32Array"));
            item.set("indices", copy_array(std::vector<uint16_t>(mesh.indices.begin(), mesh.indices.end()), "Uint16Array"));
            item.set("transform", copy_array(std::vector<float>(mesh.transform.m.begin(), mesh.transform.m.end()), "Float32Array"));
            meshes.call<void>("push", item);
        }
        auto asset = val::object();
        asset.set("kind", std::string("model"));
        asset.set("key", name);
        asset.set("meshes", meshes);
        pending.call<void>("push", asset);
        return true;
    }

public:
    val load(val bytes) {
        try {
            rk::Bytes buffer(bytes["length"].as<size_t>());
            val(emscripten::typed_memory_view(buffer.size(), buffer.data())).call<void>("set", bytes);
            auto dictionary = std::make_shared<rk::ParticleDictionary>(rk::read_ypt(buffer));
            library.add(dictionary);
            // EffectLibrary exposes embedded drawables by index, while particle rules
            // can retain the descriptive name from the same reference.
            for (const auto& block : dictionary->blocks()) {
                if (block->type != rk::PtxType::ParticleDrawables) continue;
                for (const auto& link : block->drawables) {
                    auto name = block->string_at(link.at - 8);
                    if (!name.empty()) drawable_aliases.try_emplace(name, "#" + std::to_string(link.index));
                }
            }
            auto out = val::array();
            for (auto& name : library.effect_names()) out.call<void>("push", name);
            return out;
        } catch (const std::exception& error) { return val(std::string(error.what())); }
    }

    val frame(std::string action, std::string name, float dt) {
        try {
            if (action == "select") effect = std::make_unique<EffectInstance>(library.effect(name), library);
            if (action == "restart" && effect) effect->restart();
            if (action == "step" && effect && std::isfinite(dt)) effect->update(std::clamp(dt, 0.0f, 0.05f));
            auto out = val::object();
            auto batches = val::array();
            pending = val::array();
            if (effect) for (auto* batch : effect->all_batches()) {
                if (batch->particles.empty()) continue;
                const auto& rule = *batch->rule;
                if (rule.draw_type == 0 && rule.sprite && rule.sprite->disabled) continue;
                if (rule.draw_type == 2 && rule.trail && rule.trail->disabled) continue;
                texture(rule.texture, library.texture(rule.texture));
                auto names = val::array();
                for (auto& name : rule.drawables)
                    if (rule.draw_type == 1 && model(name)) names.call<void>("push", name);
                auto item = val::object();
                item.set("models", names);
                item.set("texture", rule.texture);
                item.set("id", double(reinterpret_cast<uintptr_t>(batch)));
                item.set("type", rule.draw_type);
                item.set("columns", batch->grid.columns);
                item.set("rows", batch->grid.rows);
                item.set("frameBlend", rule.animate && rule.animate->blend);
                item.set("rgbOnly", rule.diffuse_mode == 4);
                item.set("depthTest", rule.depth_test);
                item.set("depthWrite", rule.depth_write);
                item.set("blend", blend_mode(rule));
                const auto alignment = rule.draw_type == 2 && rule.trail ? rule.trail->align :
                    (rule.sprite ? rule.sprite->align : Alignment::CameraFacing);
                item.set("alignment", int(alignment));
                auto axis = rule.sprite ? rule.sprite->axis : rk::Vec3{0, 0, 1};
                item.set("axis", val::array(std::vector<float>{axis.x, axis.y, axis.z}));
                std::vector<float> data;
                data.reserve(batch->particles.size() * 24);
                std::vector<uint32_t> seeds;
                for (auto& p : batch->particles) {
                    data.insert(data.end(), {p.position.x,p.position.y,p.position.z,p.velocity.x,p.velocity.y,p.velocity.z,
                        p.size.x,p.size.y,p.size.z,p.colour.x,p.colour.y,p.colour.z,p.colour.w,
                        p.angle,p.angles.y,p.angles.z,p.frame,float(p.flip_u),float(p.flip_v),
                        p.tblr.x,p.tblr.y,p.tblr.z,p.tblr.w,p.age});
                    seeds.push_back(p.seed);
                }
                item.set("data", copy_array(data, "Float32Array"));
                item.set("seeds", copy_array(seeds, "Uint32Array"));
                batches.call<void>("push", item);
            }
            out.set("batches", batches);
            out.set("assets", pending);
            out.set("finished", !effect || effect->finished());
            return out;
        } catch (const std::exception& error) { return val(std::string(error.what())); }
    }
};

EMSCRIPTEN_BINDINGS(particle_view) {
    emscripten::class_<Player>("Player").constructor<>().function("load", &Player::load).function("frame", &Player::frame);
}
