using System.Collections.Generic;
using UnityEngine;

public class ClothSetup : MonoBehaviour
{
    [System.Serializable]
    public class Layer
    {
        public string name;
        public bool simulate;
        public float stiffness;
        public float damping;
        public Collider solidCollider;
    }

    public List<Layer> layers = new List<Layer>();

    void Awake()
    {
        layers.Clear();
        layers.Add(new Layer { name = "Shirt", simulate = true, stiffness = 0.6f, damping = 0.1f });
        layers.Add(new Layer { name = "Vest", simulate = true, stiffness = 0.6f, damping = 0.1f });
        layers.Add(new Layer { name = "Jacket", simulate = false, stiffness = 1f, damping = 0f, solidCollider = GetComponent<BoxCollider>() });
        foreach (var layer in layers) Apply(layer);
    }

    void Apply(Layer layer)
    {
        var target = transform.Find(layer.name);
        if (target == null) return;
        var cloth = target.GetComponent<Cloth>();
        if (cloth == null) return;
        cloth.enabled = layer.simulate;
        cloth.stretchingStiffness = layer.stiffness;
        cloth.damping = layer.damping;
    }
}
