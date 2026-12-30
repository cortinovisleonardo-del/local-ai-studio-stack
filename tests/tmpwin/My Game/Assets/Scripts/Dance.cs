using UnityEngine;
public class Dance : MonoBehaviour
{
    public Animator animator;
    void Start() { animator.Play("Dance"); }
}
